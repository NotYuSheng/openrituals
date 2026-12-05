import {
  MilestonesResponseSchema,
  SprintResponseSchema,
  StandupReferencesSchema,
} from "@openrituals/shared";
import { useEffect, useState } from "react";
import { fetchParsed } from "./api.js";
import type { RefChoice } from "./StandupRefs.js";
import { currentSprint } from "./standupLayout.js";

/**
 * What # and ! suggest outside Today's form (#186): the current sprint's open issues and your
 * merge requests, as Today has them. Loaded once per team; empty until then (or if GitLab
 * can't be reached: suggestions are a help).
 */
export function useTicketChoices(group: string, myUsername: string | null): RefChoice[] {
  const [choices, setChoices] = useState<RefChoice[]>([]);
  useEffect(() => {
    if (!group) return;
    let live = true;
    const g = encodeURIComponent(group);
    const today = new Date().toISOString().slice(0, 10);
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
      setChoices([
        ...(sprint?.sprint.items ?? [])
          .filter((i) => i.state === "open")
          .map((i) => ({
            ref: i.ref,
            projectPath: i.projectPath,
            title: i.title,
            webUrl: i.webUrl,
            kind: "issue" as const,
            mine: Boolean(myUsername && i.assignees.some((a) => a.username === myUsername)),
          })),
        ...(refs?.mergeRequests ?? []).map((m) => ({
          ref: m.ref,
          projectPath: m.projectPath,
          title: m.title,
          webUrl: m.webUrl,
          kind: "mr" as const,
          mine: true,
        })),
      ]);
    })();
    return () => {
      live = false;
    };
  }, [group, myUsername]);
  return choices;
}
