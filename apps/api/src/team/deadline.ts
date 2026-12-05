import {
  DEFAULT_PATTERN,
  dayAvailability,
  readTeamSettings,
  standupDaysFor,
  weekdayIndex,
  zonedNow,
} from "@openrituals/shared";
import type { AvailabilityStore, NewNotification, Roster } from "./store.js";

/** Who notifications from OpenRituals itself come from. */
const OPENRITUALS = { gitlabUserId: 0, name: "OpenRituals" };

/** The group's path and its parents', lowercase, for holidays. */
const paths = (groupPath: string) => {
  const parts = groupPath.toLowerCase().split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/** Whether someone was due to post that day and hasn't: a standup day they work, no update. */
async function lateToday(
  store: AvailabilityStore,
  roster: Roster,
  date: string,
  teamDays: readonly boolean[],
): Promise<Roster["members"]> {
  const ids = roster.members.map((m) => m.gitlabUserId);
  const [own, patterns, timeOff, holidays, standups] = await Promise.all([
    store.standupDays(roster.groupId, ids),
    store.patterns(roster.scope, ids),
    store.timeOff(roster.scope, ids, date, date),
    store.holidays(
      paths(roster.groupPath),
      { id: roster.groupId, path: roster.groupPath.toLowerCase() },
      date,
      date,
    ),
    store.standups(roster.groupId, date, date),
  ]);
  const posted = new Set(standups.map((s) => s.gitlabUserId));
  const holidaySet = new Set(holidays.map((h) => h.date));
  return roster.members.filter((m) => {
    if (posted.has(m.gitlabUserId)) return false;
    if (!standupDaysFor(teamDays, own.get(m.gitlabUserId))[weekdayIndex(date)]) return false;
    const day = dayAvailability(
      date,
      patterns.get(m.gitlabUserId) ?? DEFAULT_PATTERN,
      timeOff.filter((t) => t.gitlabUserId === m.gitlabUserId),
      holidaySet,
    );
    return day.available > 0;
  });
}

/**
 * At each team's standup deadline (#183), tells everyone due to post who hasn't that they're
 * late, and (if the team asks) its leads who is. Once a team a day: each run is claimed first,
 * so two runs or replicas can't both do it. Returns how many notifications went out.
 */
export async function noteLateStandups(store: AvailabilityStore, now: Date): Promise<number> {
  let sent = 0;
  for (const roster of await store.rosters()) {
    try {
      const { standup } = readTeamSettings(await store.getSettings(roster.groupId)).settings;
      if (!standup.postBy || !standup.timeZone) continue;
      const here = zonedNow(standup.timeZone, now);
      if (here.time < standup.postBy) continue;
      if (!(await store.claimDeadline(roster.groupId, here.date))) continue;
      const late = await lateToday(store, roster, here.date, standup.days);
      if (!late.length) continue;
      const base = {
        groupId: roster.groupId,
        groupPath: roster.groupPath,
        actor: OPENRITUALS,
        date: here.date,
        responseId: null,
        onReply: false,
      };
      const notes: NewNotification[] = late.map((m) => ({
        ...base,
        recipient: m.gitlabUserId,
        kind: "late",
        owner: { gitlabUserId: m.gitlabUserId, username: m.username, name: m.name },
        text: `Due by ${standup.postBy}`,
      }));
      if (standup.lateToLeads) {
        for (const lead of roster.members.filter((m) => m.lead)) {
          const others = late.filter((m) => m.gitlabUserId !== lead.gitlabUserId);
          if (!others.length) continue;
          notes.push({
            ...base,
            recipient: lead.gitlabUserId,
            kind: "team_late",
            owner: { gitlabUserId: lead.gitlabUserId, username: lead.username, name: lead.name },
            text: `${others.map((m) => m.name).join(", ")} (due by ${standup.postBy})`,
          });
        }
      }
      await store.addNotifications(notes);
      sent += notes.length;
    } catch (err) {
      console.warn(`Standup deadline for ${roster.groupPath} failed:`, String(err));
    }
  }
  return sent;
}
