import {
  MilestonesResponseSchema,
  StandupFeedSchema,
  TeamConversationSchema,
  TeamIntegrationsSchema,
} from "@openrituals/shared";
import { MessageCircle, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CONVERSATION_SLOT } from "./AppShell.js";
import { fetchParsed } from "./api.js";
import { othersSince } from "./conversationLayout.js";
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
  const [lead, setLead] = useState(false);
  const [people, setPeople] = useState<{ username: string; name: string; id: number }[]>([]);
  useEffect(() => {
    setSprint(undefined);
    setLead(false);
    setPeople([]);
    if (!group || !on) return;
    let live = true;
    const g = encodeURIComponent(group);
    const today = localToday();
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => {
        const m = currentSprint(v.milestones, today);
        if (live) setSprint(m ? { id: m.id, title: m.title } : null);
      })
      .catch(() => live && setSprint(null));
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
  return { sprint, lead, refTeam };
}

/** The team conversation's own page, under Sprint (#557). */
export function ConversationPage({
  group,
  me,
  active,
}: {
  group: string;
  me: number;
  active: boolean;
}) {
  const { sprint, lead, refTeam } = useConversationSetup(group, me, true);
  return (
    <section aria-label="Team conversation" className="flex flex-col gap-3 py-2">
      <h2 className="sr-only">Team conversation</h2>
      {sprint === undefined ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : (
        <TeamConversationPanel
          key={`${group}:${sprint?.id ?? "none"}`}
          group={group}
          milestone={sprint?.id ?? null}
          me={me}
          lead={lead}
          refTeam={refTeam}
          page="conversation"
          active={active}
          tall
        />
      )}
    </section>
  );
}

/**
 * Others' messages since you last read the current sprint's conversation (#557): checked on
 * opening a team, every minute, when the tab comes back into view, and when the pop-up closes.
 */
function useNewMessages(group: string, me: number, sprint: string | null | undefined) {
  const [n, setN] = useState(0);
  const refresh = useCallback(() => {
    if (!group || sprint === undefined) return;
    const q = new URLSearchParams({ group, limit: "20", ...(sprint && { milestone: sprint }) });
    fetchParsed(`/api/v1/team-conversation?${q}`, (v) => TeamConversationSchema.parse(v))
      .then((v) => setN(othersSince(v.messages, readUpTo(readKey(group, me, sprint)), me).length))
      .catch(() => undefined); // the count is a help; the conversation shows the truth
  }, [group, me, sprint]);
  useEffect(() => {
    setN(0);
    refresh();
    const t = setInterval(refresh, 60_000);
    const seen = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [refresh]);
  return [n, refresh] as const;
}

/**
 * A round button at the bottom right of every page but the conversation's own (#557): opens
 * the team conversation in a pop-up, with how many of others' messages are new. On phones it
 * sits above the tab bar.
 */
export function ConversationLauncher({ group, me }: { group: string; me: number }) {
  const [open, setOpen] = useState(false);
  const { sprint, lead, refTeam } = useConversationSetup(group, me, true);
  const [fresh, refresh] = useNewMessages(
    group,
    me,
    sprint === undefined ? undefined : (sprint?.id ?? null),
  );
  /** The button it was opened from, which gets focus back on closing. */
  const opener = useRef<HTMLButtonElement | null>(null);
  const openFrom = (b: HTMLButtonElement) => {
    opener.current = b;
    setOpen(true);
  };
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(CONVERSATION_SLOT)), []);
  const badge = fresh > 0 && (
    <span
      aria-hidden="true"
      className="absolute -top-1 -right-1 min-w-5 rounded-full border-2 border-background bg-foreground px-1 text-center text-xs font-semibold text-background"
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
        if (!o) refresh();
      }}
    >
      {/* Round, at the bottom right, from md up: on phones a sticky bar (Post update) is there. */}
      <button
        type="button"
        aria-label={label}
        title="Team conversation"
        onClick={(e) => openFrom(e.currentTarget)}
        className="fixed right-6 bottom-6 z-30 hidden size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring md:inline-flex"
      >
        <MessageCircle aria-hidden="true" className="size-6" />
        {badge}
      </button>
      {/* On phones, in the top bar, as the Inbox's bell was. */}
      {slot &&
        createPortal(
          <button
            type="button"
            aria-label={label}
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
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            opener.current?.focus();
          }}
          className="fixed inset-x-2 top-2 bottom-2 z-50 flex flex-col overflow-y-auto rounded-xl bg-background p-2 shadow-xl sm:inset-x-auto sm:top-auto sm:right-6 sm:bottom-6 sm:max-h-[calc(100dvh-3rem)] sm:w-[min(42rem,calc(100vw-3rem))]"
        >
          <div className="flex items-center justify-between gap-2 px-2">
            <DialogPrimitive.Title className="sr-only">Team conversation</DialogPrimitive.Title>
            <span />
            <DialogPrimitive.Close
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
              active={open}
              tall
            />
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
