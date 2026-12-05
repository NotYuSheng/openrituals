import {
  helpLabel,
  type StandupEntry,
  StandupEntrySchema,
  sharedProject,
} from "@openrituals/shared";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed } from "./api.js";
import { readUpdate } from "./Notifications.js";
import { openPage, pageHref } from "./nav.js";
import { LinkedText } from "./StandupRefs.js";
import { StandupResponses } from "./StandupResponses.js";

/** A link to one update's page (#162). */
export const updateHref = (group: string, username: string, date: string) =>
  pageHref("update", group, { person: username, date });

/** Opens one update's page in place, marking that it was reached from inside the app. */
export function openUpdate(group: string, username: string, date: string) {
  window.history.pushState({ fromApp: true }, "", updateHref(group, username, date));
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

const RAG_NAME = { green: "Green", amber: "Amber", red: "Red" } as const;

const longDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });

/** Whose update and which day the address asks for, following in-app navigation. */
function useWanted(): { person: string; date: string } {
  const read = () => {
    const q = new URLSearchParams(window.location.search);
    return { person: q.get("person") ?? "", date: q.get("date") ?? "" };
  };
  const [wanted, setWanted] = useState(read);
  useEffect(() => {
    const onPop = () => setWanted(read());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return wanted;
}

/**
 * One standup update and its conversation (#162): the update in full, every reply, who's
 * helping and who has seen it, and replying, helping and seen as in Team today.
 */
export function StandupUpdatePage({ group }: { group: string }) {
  const { person, date } = useWanted();
  const [data, setData] = useState<StandupEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const seq = useRef(0);
  const valid = person !== "" && /^\d{4}-\d{2}-\d{2}$/.test(date);

  const load = useCallback(() => {
    if (!valid) return;
    const q = new URLSearchParams({ group, person, date });
    // Only the newest request counts: a slower one for another update never lands.
    const n = ++seq.current;
    fetchParsed(`/api/v1/standups/entry?${q}`, (v) => StandupEntrySchema.parse(v))
      .then((v) => {
        if (n !== seq.current) return;
        setData(v);
        setError(null);
      })
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group, person, date, valid]);

  useEffect(() => {
    setData(null);
    setError(null);
    load();
  }, [load]);
  // Opening an update reads its notifications (#173).
  // Only from what's loaded: while the next update loads, `data` is still the last one.
  const readKey = data?.entry
    ? `${data.group.path}\n${data.person.gitlabUserId}\n${data.entry.date}`
    : null;
  useEffect(() => {
    if (!readKey) return;
    const [g = "", id = "", d = ""] = readKey.split("\n");
    readUpdate(g, Number(id), d);
  }, [readKey]);
  // Arriving here: the heading takes focus, so screen readers start at the update.
  useEffect(() => {
    if (data) heading.current?.focus();
  }, [data?.person.username, data?.entry?.date]);

  const back = (
    <a
      href={pageHref("standup", group)}
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-primary underline"
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        // Back where you came from, only if that was in the app (not GitLab or chat).
        if ((window.history.state as { fromApp?: boolean } | null)?.fromApp) {
          window.history.back();
        } else openPage("standup", group);
      }}
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      Back to the team's standups
    </a>
  );

  if (!valid) {
    return (
      <section className="flex flex-col gap-3 py-6">
        {back}
        <p>This link doesn't say whose update or which day.</p>
      </section>
    );
  }
  // A failed refresh keeps the update on screen, with the error above it.
  if (error && !data) {
    return (
      <section className="flex flex-col gap-3 py-6">
        {back}
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      </section>
    );
  }
  if (!data) return <p className="py-6">Loading the update…</p>;

  const { entry } = data;
  const ctx = {
    gitlabUrl: data.refs.gitlabUrl,
    projects: data.refs.projects,
    groupPath: data.group.path,
    defaultProject: sharedProject(entry?.tickets ?? []),
    people: data.people.map((p) => p.username),
  };
  const lines = entry
    ? (
        [
          ["Done", entry.done],
          ["Next", entry.next],
          [helpLabel(entry.rag), entry.blockers],
        ] as const
      ).filter(([, t]) => t)
    : [];
  return (
    <section aria-labelledby="update-h" className="flex max-w-[760px] flex-col gap-4 py-6">
      {back}
      <div>
        <h2 id="update-h" ref={heading} tabIndex={-1} className="text-2xl font-bold outline-none">
          {data.person.gitlabUserId === data.me.gitlabUserId ? "Your" : `${data.person.name}'s`}{" "}
          update
        </h2>
        <p className="text-muted-foreground">
          {longDay(date)}
          {entry?.rag && ` · due dates ${RAG_NAME[entry.rag]}`}
          {entry &&
            ` · posted ${new Date(entry.updatedAt).toLocaleTimeString("en-GB", {
              hour: "2-digit",
              minute: "2-digit",
            })}`}
        </p>
      </div>
      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
      {!entry && <p>Nothing was posted that day.</p>}
      {entry?.notWorking && <p>Not working that day.</p>}
      {entry && !entry.notWorking && (
        <article className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
          {entry.tickets.length > 0 && (
            <p className="font-mono text-sm text-accent-foreground">
              <LinkedText text={entry.tickets.join(", ")} ctx={ctx} />
            </p>
          )}
          <dl className="flex flex-col gap-2">
            {lines.map(([label, t]) => (
              <div key={label}>
                <dt className="font-semibold">{label}</dt>
                <dd className="whitespace-pre-line text-ink-2">
                  <LinkedText text={t} ctx={ctx} />
                </dd>
              </div>
            ))}
          </dl>
          <StandupResponses
            feed={data}
            group={group}
            entry={entry}
            ctx={ctx}
            onChanged={load}
            startReplying
          />
        </article>
      )}
    </section>
  );
}

/** A real link to one update's page, opened in place (#162). */
export function UpdateLink({
  group,
  username,
  date,
  className,
  children,
}: {
  group: string;
  username: string;
  date: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={updateHref(group, username, date)}
      className={className}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openUpdate(group, username, date);
      }}
    >
      {children}
    </a>
  );
}
