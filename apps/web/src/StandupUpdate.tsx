import { pickedProjects, type StandupEntry, StandupEntrySchema } from "@openrituals/shared";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed } from "./api.js";
import { readUpdate } from "./Notifications.js";
import { openPage, pageHref } from "./nav.js";
import { UpdateThread } from "./StandupThread.js";

/** A link to one update's page (#162). */
export const updateHref = (group: string, username: string, date: string) =>
  pageHref("update", group, { person: username, date });

/** Opens one update's page in place, marking that it was reached from inside the app. */
export function openUpdate(group: string, username: string, date: string) {
  window.history.pushState({ fromApp: true }, "", updateHref(group, username, date));
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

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
 * One person's update for a day, with its conversation (#162), reloadable; each load records
 * that you've seen what it showed (#173, #182). For the update's page and Team today's reading
 * pane (#199). `active` false: nothing is loaded or recorded.
 */
export function useUpdateEntry(
  group: string,
  person: string,
  date: string,
  active = true,
  options: {
    /** Whether loading it counts as opening it (false: shown, not recorded as seen). */
    record?: boolean;
    /** Called once a view is recorded (e.g. to reload a list that marks what's new). */
    onRead?: () => void;
  } = {},
) {
  const record = options.record ?? true;
  const onRead = useRef(options.onRead);
  onRead.current = options.onRead;
  const [data, setData] = useState<StandupEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const valid = active && person !== "" && /^\d{4}-\d{2}-\d{2}$/.test(date);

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
  // Each load (a refresh too) records what it showed, as of when it was read (#182).
  const readKey = data?.entry
    ? `${data.group.path}\n${data.person.gitlabUserId}\n${data.entry.date}\n${data.loadedAt ?? ""}`
    : null;
  useEffect(() => {
    if (!readKey || !record) return;
    const [g = "", id = "", d = "", at = ""] = readKey.split("\n");
    readUpdate(g, Number(id), d, at || undefined);
    onRead.current?.();
  }, [readKey, record]);
  return { data, error, load, valid };
}

/** What #12, !34 and @name in an update link against. */
export const entryContext = (data: StandupEntry) => ({
  gitlabUrl: data.refs.gitlabUrl,
  projects: data.refs.projects,
  groupPath: data.group.path,
  ...pickedProjects(data.entry?.tickets ?? []),
  people: data.people.map((p) => p.username),
});

/**
 * One standup update and its conversation (#162): the update in full, every reply, who's
 * helping and who has seen it, and replying, helping and seen as in Team today.
 */
export function StandupUpdatePage({ group }: { group: string }) {
  const { person, date } = useWanted();
  const { data, error, load, valid } = useUpdateEntry(group, person, date);
  const heading = useRef<HTMLHeadingElement>(null);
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
  const ctx = entryContext(data);
  return (
    <section aria-labelledby="update-h" className="flex max-w-[760px] flex-col gap-4 py-6">
      {back}
      <div>
        <h2 id="update-h" ref={heading} tabIndex={-1} className="text-2xl font-bold outline-none">
          {data.person.gitlabUserId === data.me.gitlabUserId ? "Your" : `${data.person.name}'s`}{" "}
          update
        </h2>
        <p className="text-muted-foreground">{longDay(date)}</p>
      </div>
      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
      {!entry && <p>Nothing was posted that day.</p>}
      {entry?.notWorking && <p>Not working that day.</p>}
      {entry && !entry.notWorking && (
        <UpdateThread data={data} entry={entry} group={group} ctx={ctx} onChanged={load} />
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
  onOpened,
  children,
}: {
  group: string;
  username: string;
  date: string;
  className?: string;
  /** Once it's opened in place: a pop-up holding the link closes (#575). */
  onOpened?: () => void;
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
        onOpened?.();
      }}
    >
      {children}
    </a>
  );
}
