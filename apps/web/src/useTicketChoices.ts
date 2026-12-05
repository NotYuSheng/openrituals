import {
  MilestonesResponseSchema,
  SprintResponseSchema,
  StandupReferencesSchema,
} from "@openrituals/shared";
import { useEffect, useState } from "react";
import { fetchParsed } from "./api.js";
import { localToday } from "./Roadmap.js";
import type { RefChoice } from "./StandupRefs.js";
import { currentSprint } from "./standupLayout.js";

type Item = {
  ref: string;
  projectPath: string;
  title: string;
  webUrl: string;
  assignees: readonly { username: string }[];
};
type Mr = { ref: string; projectPath: string; title: string; webUrl: string };

/**
 * The sprint's open issues and your merge requests as things a standup mentions, yours first
 * (#112, #186). One mapping for Today and everywhere else.
 */
export function ticketRefChoices(
  items: readonly Item[],
  mergeRequests: readonly Mr[],
  myUsername: string | null | undefined,
): RefChoice[] {
  return [
    ...items.map((i) => ({
      ref: i.ref,
      projectPath: i.projectPath,
      title: i.title,
      webUrl: i.webUrl,
      kind: "issue" as const,
      mine: Boolean(myUsername && i.assignees.some((a) => a.username === myUsername)),
    })),
    ...mergeRequests.map((m) => ({
      ref: m.ref,
      projectPath: m.projectPath,
      title: m.title,
      webUrl: m.webUrl,
      kind: "mr" as const,
      mine: true,
    })),
  ];
}

/**
 * What # and ! suggest outside Today's form (#186): the current sprint's open issues and your
 * merge requests, as Today has them. Loaded once per team; empty until then (or if GitLab
 * can't be reached: suggestions are a help).
 */
export function useTicketChoices(group: string, myUsername: string | null): RefChoice[] {
  const [choices, setChoices] = useState<RefChoice[]>([]);
  useEffect(() => {
    // Another team's tickets never linger while this one's load (or if they can't).
    setChoices([]);
    if (!group) return;
    let live = true;
    const g = encodeURIComponent(group);
    // Your local date, as Today uses, so the sprint is the same one.
    const today = localToday();
    (async () => {
      const [milestones, refs] = await Promise.all([
        fetchParsed(`/api/v1/milestones?group=${g}`, (v) =>
          MilestonesResponseSchema.parse(v),
        ).catch(() => null),
        fetchParsed(`/api/v1/standups/references?group=${g}`, (v) =>
          StandupReferencesSchema.parse(v),
        ).catch(() => null),
      ]);
      const milestone = currentSprint(milestones?.milestones ?? [], today);
      const sprint = milestone
        ? await fetchParsed(
            `/api/v1/sprint?${new URLSearchParams({ group, milestone: milestone.id, today })}`,
            (v) => SprintResponseSchema.parse(v),
          ).catch(() => null)
        : null;
      if (!live) return;
      setChoices(
        ticketRefChoices(
          (sprint?.sprint.items ?? []).filter((i) => i.state === "open"),
          refs?.mergeRequests ?? [],
          myUsername,
        ),
      );
    })();
    return () => {
      live = false;
    };
  }, [group, myUsername]);
  return choices;
}
