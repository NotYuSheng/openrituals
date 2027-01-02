import {
  MilestonesResponseSchema,
  reminderExcerpt,
  StandupFeedSchema,
  TeamConversationSchema,
  TeamIntegrationsSchema,
} from "@openrituals/shared";
import { MessageCircle, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Avatar } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { newestOf, othersSince } from "./conversationLayout.js";
import { useUrlRequest } from "./nav.js";
import { localToday } from "./Roadmap.js";
import { currentSprint } from "./standupLayout.js";
import { readKey, readUpTo, TeamConversationPanel } from "./TeamConversation.js";
import { useTicketChoices } from "./useTicketChoices.js";

/**
 * What the team conversation needs outside Today (#557): the current sprint, whether you're a
 * lead, and who and what #, ! and @ suggest. Each part is a help; it shows without them.
 */
function useConversationSetup(group: string, me: number, on: boolean) {
  const [sprint, setSprint] = useState<{ id: string; title: string } | null | undefined>(undefined);
  /** The team's sprints that have started, latest first, to read an earlier one back (#484). */
  const [sprints, setSprints] = useState<{ id: string; title: string }[]>([]);
  // Today, kept current: the sprint can change while the app is open (#558 review).
  const [today, setToday] = useState(localToday);
  useEffect(() => {
    const check = () => setToday(localToday());
    const t = setInterval(check, 10 * 60_000);
    const seen = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
    };
  }, []);
  const [lead, setLead] = useState(false);
  const [people, setPeople] = useState<{ username: string; name: string; id: number }[]>([]);
  useEffect(() => {
    if (!group || !on) return;
    let live = true;
    const g = encodeURIComponent(group);
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => {
        if (!live) return;
        const m = currentSprint(v.milestones, today);
        // The same sprint keeps its object, so nothing showing it starts again.
        setSprint((was) =>
          was && m && was.id === m.id ? was : m ? { id: m.id, title: m.title } : null,
        );
        setSprints(
          v.milestones
            .filter((x) => x.startDate && x.startDate <= today)
            .sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""))
            .slice(0, 24)
            .map((x) => ({ id: x.id, title: x.title })),
        );
      })
      .catch(() => live && setSprint((was) => (was === undefined ? null : was)));
    return () => {
      live = false;
    };
  }, [group, on, today]);
  useEffect(() => {
    setSprint(undefined);
    setSprints([]);
    setLead(false);
    setPeople([]);
    if (!group || !on) return;
    let live = true;
    const g = encodeURIComponent(group);
    const today = localToday();
    fetchParsed(`/api/v1/team-integrations?group=${g}`, (v) => TeamIntegrationsSchema.parse(v))
      .then((v) => live && setLead(v.editable))
      .catch(() => undefined);
    fetchParsed(`/api/v1/standups?${new URLSearchParams({ group, today })}`, (v) =>
      StandupFeedSchema.parse(v),
    )
      .then(
        (v) =>
          live &&
          setPeople(
            v.people.map((p) => ({ username: p.username, name: p.name, id: p.gitlabUserId })),
          ),
      )
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [group, on]);
  const myUsername = people.find((p) => p.id === me)?.username ?? null;
  const choices = useTicketChoices(on ? group : "", myUsername);
  const refTeam = {
    choices,
    projects: [...new Set(choices.map((c) => c.projectPath))],
    groupPath: group,
    people: people.map((p) => p.username),
    myChoices: choices,
    peopleChoices: people
      .filter((p) => p.id !== me)
      .map((p) => ({ username: p.username, name: p.name })),
  };
  return { sprint, sprints, lead, refTeam };
}

/**
 * The team conversation's own page, under Sprint (#557): the current sprint's, or an earlier
 * one's read back (#484), chosen here or by ?milestone= (from Today on an earlier day).
 */
export function ConversationPage({
  group,
  me,
  active,
}: {
  group: string;
  me: number;
  active: boolean;
}) {
  const { sprint, sprints, lead, refTeam } = useConversationSetup(group, me, true);
  const [asked, askedDone] = useUrlRequest("milestone", "conversation");
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!asked) return;
    setChosen(asked);
    askedDone();
  }, [asked, askedDone]);
  const shown = (chosen && sprints.find((x) => x.id === chosen)) || sprint || null;
  const earlier = shown && sprint && shown.id !== sprint.id;
  const picker = sprints.length > 1 && (
    <select
      aria-label="Sprint"
      className="min-h-11 max-w-full rounded-md border border-border bg-card px-2 text-sm font-semibold"
      value={shown?.id ?? ""}
      onChange={(e) => setChosen(e.target.value === sprint?.id ? null : e.target.value)}
    >
      {sprints.map((x) => (
        <option key={x.id} value={x.id}>
          {x.title}
          {x.id === sprint?.id ? " (current)" : ""}
        </option>
      ))}
    </select>
  );
  return (
    // The window's height, less the top bar (phones) and the page's padding (#561).
    <section
      aria-label="Team conversation"
      className="flex h-[calc(100dvh-11rem)] min-h-fit flex-col gap-2 md:h-[calc(100dvh-2rem)]"
    >
      <h2 className="sr-only">Team conversation</h2>
      {sprint === undefined ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : (
        <TeamConversationPanel
          key={`${group}:${sprint?.id ?? "none"}`}
          group={group}
          milestone={shown?.id ?? null}
          current={sprint?.id ?? null}
          title={earlier ? (shown?.title ?? null) : null}
          onShown={(id) => setChosen(id === sprint?.id ? null : id)}
          me={me}
          lead={lead}
          refTeam={refTeam}
          // Each return to the page reads a link's ?message= again (#558 review).
          page={active ? "conversation" : "away"}
          active={active}
          picker={picker}
          tall
        />
      )}
    </section>
  );
}

/** Where the phone top bar takes the team conversation's button (#557). */
export const CONVERSATION_SLOT = "conversation-slot";

/** How many of others' messages are new to you, for the sidebar's item too (#559). */
let newCount = 0;
const newCountListeners = new Set<() => void>();
const setNewCount = (n: number) => {
  if (n === newCount) return;
  newCount = n;
  for (const l of newCountListeners) l();
};
const onNewCount = (l: () => void) => {
  newCountListeners.add(l);
  return () => {
    newCountListeners.delete(l);
  };
};
const readNewCount = () => newCount;
/** Others' new messages in the team conversation (#559), 0 when none or not known. */
export const useNewConversationCount = () =>
  useSyncExternalStore(onNewCount, readNewCount, readNewCount);

/** A message that just arrived, for the notice: who and how it starts. */
interface Arrival {
  id: string;
  name: string;
  avatarUrl: string | null;
  excerpt: string;
  more: number;
}

/**
 * Others' messages since you last read the current sprint's conversation (#557): checked on
 * opening a team, every 30 seconds while the tab is shown (#559), when the tab comes back into
 * view, and when the pop-up closes. One that arrives meanwhile is announced once.
 */
function useNewMessages(
  group: string,
  me: number,
  sprint: string | null | undefined,
  quiet: boolean,
) {
  const [n, setN] = useState(0);
  const [arrival, setArrival] = useState<Arrival | null>(null);
  /** The newest message seen at the last check: those after it are announced. */
  const last = useRef<string | null>(null);
  const quietNow = useRef(quiet);
  quietNow.current = quiet;
  /** Numbers each check: only the latest one's answer counts (#560 review). */
  const asked = useRef(0);
  /**
   * `rebase`: take a new starting point and announce nothing, as on closing the pop-up, where
   * what arrived was just read (#560 review).
   */
  const refresh = useCallback(
    (rebase = false) => {
      if (!group || sprint === undefined) return;
      const n = ++asked.current;
      const q = new URLSearchParams({
        group,
        by: "message",
        limit: "50",
        ...(sprint && { milestone: sprint }),
      });
      fetchParsed(`/api/v1/team-conversation?${q}`, (v) => TeamConversationSchema.parse(v))
        .then((v) => {
          if (n !== asked.current) return;
          const fresh = othersSince(v.messages, readUpTo(readKey(group, me, sprint)), me);
          setN(fresh.length);
          if (fresh.length === 0) setArrival(null);
          const since = rebase ? null : last.current;
          const arrived = since === null ? [] : othersSince(v.messages, since, me);
          const newest = newestOf(v.messages) ?? "";
          // Never back: a message announced once isn't announced again.
          if (last.current === null || newest > last.current) last.current = newest;
          const first = arrived.at(-1);
          if (!first || quietNow.current) return;
          const who = v.people.find((p) => p.gitlabUserId === first.author);
          setArrival({
            id: first.id,
            name: who?.name ?? "Someone",
            avatarUrl: who?.avatarUrl ?? null,
            excerpt: reminderExcerpt(first.text),
            more: arrived.length - 1,
          });
        })
        .catch(() => undefined); // the count is a help; the conversation shows the truth
    },
    [group, me, sprint],
  );
  useEffect(() => {
    setN(0);
    setArrival(null);
    last.current = null;
    refresh();
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 30_000);
    const seen = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [refresh]);
  useEffect(() => {
    setNewCount(n);
  }, [n]);
  useEffect(() => () => setNewCount(0), []);
  return { count: n, refresh, arrival, dismiss: () => setArrival(null) };
}

/**
 * A round button at the bottom right of every page but the conversation's own (#557): opens
 * the team conversation in a pop-up, with how many of others' messages are new. On phones it
 * sits above the tab bar.
 */
export function ConversationLauncher({ group, me }: { group: string; me: number }) {
  const [open, setOpen] = useState(false);
  const { sprint, lead, refTeam } = useConversationSetup(group, me, true);
  const {
    count: fresh,
    refresh,
    arrival,
    dismiss,
  } = useNewMessages(group, me, sprint === undefined ? undefined : (sprint?.id ?? null), open);
  /** The button it was opened from, which gets focus back on closing. */
  const opener = useRef<HTMLButtonElement | null>(null);
  const openFrom = (b: HTMLButtonElement) => {
    opener.current = b;
    // Opened any way, what the notice says is read there (#560 review).
    dismiss();
    setOpen(true);
  };
  const content = useRef<HTMLDivElement>(null);
  /**
   * An edit being written is lost on closing (a new message or an answer isn't: it's kept), so
   * closing asks first (#558 review).
   */
  const mayClose = () =>
    ![...(content.current?.querySelectorAll<HTMLTextAreaElement>("article textarea") ?? [])].some(
      (t) => t.value.trim(),
    ) || window.confirm("Close the team conversation? The edit you're writing will be lost.");
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(CONVERSATION_SLOT)), []);
  const badge = fresh > 0 && (
    <span
      aria-hidden="true"
      className="absolute -top-1 -right-1 min-w-5 rounded-full border-2 border-background bg-destructive px-1 text-center text-xs font-bold text-background"
    >
      {fresh}
    </span>
  );
  const label = `Team conversation${fresh ? `, ${fresh} new ${fresh === 1 ? "message" : "messages"}` : ""}`;
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) refresh(true);
      }}
    >
      {/* Round, at the bottom right, from md up: on phones a sticky bar (Post update) is there. */}
      <button
        type="button"
        aria-label={label}
        title="Team conversation"
        data-conversation
        onClick={(e) => openFrom(e.currentTarget)}
        className="fixed right-6 bottom-6 z-30 hidden size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:inline-flex"
      >
        {/* A ring while a message has just arrived (#559); still for reduced motion. */}
        {arrival && (
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-primary opacity-40 motion-safe:animate-ping"
          />
        )}
        <MessageCircle aria-hidden="true" className="size-6" />
        {badge}
      </button>
      {/* A message from someone else, as it arrives (#559): who, how it starts, Open. */}
      <div
        aria-live="polite"
        className="fixed inset-x-3 top-16 z-40 md:inset-x-auto md:top-auto md:right-6 md:bottom-24 md:w-80"
      >
        {arrival && !open && (
          <div className="flex flex-col gap-2 rounded-xl border-2 border-primary bg-card p-3 shadow-xl">
            <div className="flex items-start gap-2">
              <Avatar name={arrival.name} url={arrival.avatarUrl} size={32} />
              <p className="min-w-0 flex-1 text-sm">
                <strong>{arrival.name}</strong> wrote to the team
                {arrival.more > 0 &&
                  ` (and ${arrival.more} more ${arrival.more === 1 ? "message" : "messages"})`}
                :<span className="mt-0.5 line-clamp-2 block text-ink-2">{arrival.excerpt}</span>
              </p>
              <button
                type="button"
                aria-label="Dismiss the new message notice"
                onClick={dismiss}
                className="-mt-1 -mr-1 inline-flex size-11 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
            <Button
              className="min-h-11 self-start"
              onClick={(e) => {
                dismiss();
                // Focus comes back to the conversation's button that's in view.
                const back = [
                  ...document.querySelectorAll<HTMLButtonElement>("button[data-conversation]"),
                ].find((b) => b.getClientRects().length > 0);
                openFrom(back ?? e.currentTarget);
              }}
            >
              Open the conversation
            </Button>
          </div>
        )}
      </div>
      {/* On phones, in the top bar, as the Inbox's bell was. */}
      {slot &&
        createPortal(
          <button
            type="button"
            aria-label={label}
            data-conversation
            onClick={(e) => openFrom(e.currentTarget)}
            className="relative inline-flex size-11 items-center justify-center rounded-md text-ink-2 hover:bg-muted md:hidden"
          >
            <MessageCircle aria-hidden="true" className="size-5" />
            {badge}
          </button>,
          slot,
        )}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content
          ref={content}
          // It fits the window, only the messages scrolling; on a very short one (a phone held
          // sideways) it scrolls as a whole, so Post is never out of reach (#562 review).
          aria-describedby={undefined}
          // Escape first closes a # ! @ suggestion list in a box (#558 review).
          onEscapeKeyDown={(e) => {
            // Nor while answering: it drops that, in the panel.
            const at = document.activeElement;
            if (
              at?.getAttribute("aria-expanded") === "true" ||
              at?.closest("[data-replying]") ||
              !mayClose()
            )
              e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (!mayClose()) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            opener.current?.focus();
          }}
          className="fixed inset-x-2 top-2 bottom-2 z-50 flex flex-col overflow-y-auto rounded-xl bg-background p-2 shadow-xl sm:inset-x-auto sm:top-6 sm:right-6 sm:bottom-6 sm:w-[min(42rem,calc(100vw-3rem))]"
        >
          <div className="flex items-center justify-between gap-2 px-2">
            <DialogPrimitive.Title className="sr-only">Team conversation</DialogPrimitive.Title>
            <span />
            <DialogPrimitive.Close
              onClick={(e) => {
                if (!mayClose()) e.preventDefault();
              }}
              className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              aria-label="Close the team conversation"
            >
              <X aria-hidden="true" className="size-5" />
            </DialogPrimitive.Close>
          </div>
          {sprint === undefined ? (
            <p className="p-4 text-muted-foreground">Loading…</p>
          ) : (
            <TeamConversationPanel
              key={`${group}:${sprint?.id ?? "none"}`}
              group={group}
              milestone={sprint?.id ?? null}
              me={me}
              lead={lead}
              refTeam={refTeam}
              page={open ? "open" : "closed"}
              active={open}
              tall
            />
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
