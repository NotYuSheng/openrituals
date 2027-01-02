import {
  chatSafe,
  DEFAULT_PATTERN,
  dayAvailability,
  doesTheWork,
  holidayDates,
  type MemberSettings,
  readTeamSettings,
  rolesOf,
  standupDaysFor,
  weekdayIndex,
  zonedNow,
} from "@openrituals/shared";
import { type ChatConnect, chatTarget, sendChat } from "./chat.js";
import { deliver } from "./notify.js";
import type { MemberCheck, PushSender } from "./push.js";
import type { AvailabilityStore, NewNotification, Roster } from "./store.js";
import { OPENRITUALS_ACTOR } from "./store.js";

/** How long after the deadline late notices still go out (not hours later, #183). */
export const DEADLINE_WINDOW_MINUTES = 30;
/** A team list older than this isn't trusted: nobody has loaded the team for days. */
export const ROSTER_MAX_AGE_MS = 3 * 86_400_000;

const minutes = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

/** Who notifications from OpenRituals itself come from. */
const OPENRITUALS = OPENRITUALS_ACTOR;

/** The group's path and its parents', lowercase, for holidays. */
const paths = (groupPath: string) => {
  const parts = groupPath.toLowerCase().split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/**
 * Whether someone on a kept roster does the sprint's work (#313); a roster kept before access
 * levels says only whether they lead, as `teamFromRoster` reads it.
 */
export const worksIn = (m: Roster["members"][number], members: MemberSettings) =>
  doesTheWork(
    rolesOf({ username: m.username, accessLevel: m.accessLevel ?? (m.lead ? 40 : 30) }, members)
      .roles,
    members,
  );

/** Whether someone was due to post that day and hasn't: a standup day they work, no update. */
async function lateToday(
  store: AvailabilityStore,
  roster: Roster,
  date: string,
  teamDays: readonly boolean[],
  members: MemberSettings,
): Promise<Roster["members"]> {
  const ids = roster.members.map((m) => m.gitlabUserId);
  const [own, patterns, timeOff, holidays, standups] = await Promise.all([
    store.standupDays(roster.groupId, ids),
    store.patterns(roster.scope, ids, date),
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
  const holidaySet = holidayDates(holidays);
  // Accounts the team now lists as not people (#93 review), even on a roster kept before.
  const notPeople = new Set(members.notPeople.map((u) => u.toLowerCase()));
  return roster.members.filter((m) => {
    if (posted.has(m.gitlabUserId)) return false;
    if (notPeople.has(m.username.toLowerCase())) return false;
    if (
      !standupDaysFor(teamDays, own.get(m.gitlabUserId), worksIn(m, members))[weekdayIndex(date)]
    ) {
      return false;
    }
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
export async function noteLateStandups(
  store: AvailabilityStore,
  now: Date,
  /** Pushes the notices to browsers that take them (#173). */
  push?: PushSender | null,
  member?: MemberCheck,
): Promise<number> {
  let sent = 0;
  for (const roster of await store.rosters()) {
    let claimed: string | null = null;
    try {
      // A team nobody has opened for days may have changed (people left, or it stopped
      // using OpenRituals): no notices from an old list.
      if (roster.updatedAt && now.getTime() - Date.parse(roster.updatedAt) > ROSTER_MAX_AGE_MS) {
        continue;
      }
      const { standup, members } = readTeamSettings(
        await store.getSettings(roster.groupId),
      ).settings;
      if (!standup.postBy || !standup.timeZone) continue;
      const here = zonedNow(standup.timeZone, now);
      // Just after the deadline only: not hours later (a deadline set mid-afternoon, an API
      // back after an outage), and not on days before the deadline took effect.
      const past = minutes(here.time) - minutes(standup.postBy);
      if (past < 0 || past > DEADLINE_WINDOW_MINUTES) continue;
      if (standup.postByFrom && here.date < standup.postByFrom) continue;
      if (!(await store.claimDeadline(roster.groupId, here.date))) continue;
      claimed = here.date;
      const late = await lateToday(store, roster, here.date, standup.days, members);
      if (!late.length) continue;
      const base = {
        groupId: roster.groupId,
        groupPath: roster.groupPath,
        actor: OPENRITUALS,
        date: here.date,
        responseId: null,
        onReply: false,
      };
      const notes: NewNotification[] = (standup.lateToPerson ? late : []).map((m) => ({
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
      if (!notes.length) continue;
      await deliver(store, push, notes, member);
      sent += notes.length;
    } catch (err) {
      console.warn(`Standup deadline for ${roster.groupPath} failed:`, String(err));
      // Given back, so the next tick tries again (what was added already isn't repeated).
      if (claimed) await store.releaseDeadline(roster.groupId, claimed).catch(() => undefined);
    }
  }
  return sent;
}

/** "Alex", "Alex and Sam", "Alex, Jordan and Sam". */
export const namesList = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * At each team's chat reminder time (#93), posts one message to the team's chat naming who
 * works that day and hasn't posted; nothing when nobody is missing. A lead turning it on is
 * the team's say-so for this one message a day, so it isn't a draft. Once a team a day,
 * claimed first; a failed post isn't tried again (it may have reached the chat). Returns how
 * many messages went out.
 */
export async function remindInChat(
  store: AvailabilityStore,
  now: Date,
  chat: ChatConnect,
): Promise<number> {
  let sent = 0;
  for (const roster of await store.rosters()) {
    let claimed: string | null = null;
    let posting = false;
    try {
      if (roster.updatedAt && now.getTime() - Date.parse(roster.updatedAt) > ROSTER_MAX_AGE_MS) {
        continue;
      }
      const { standup, members } = readTeamSettings(
        await store.getSettings(roster.groupId),
      ).settings;
      if (!standup.chatReminderAt || !standup.timeZone) continue;
      const here = zonedNow(standup.timeZone, now);
      // Within half an hour of its time, on the same day (a late-evening time gets less).
      const past = minutes(here.time) - minutes(standup.chatReminderAt);
      if (past < 0 || past > DEADLINE_WINDOW_MINUTES) continue;
      if (standup.chatReminderFrom && here.date < standup.chatReminderFrom) continue;
      const target = await chatTarget({ ...chat, store }, roster.groupId);
      if (!target) continue;
      if (!(await store.claimChatReminder(roster.groupId, here.date))) continue;
      claimed = here.date;
      const late = await lateToday(store, roster, here.date, standup.days, members);
      if (!late.length) continue;
      const due = standup.postBy ? ` (due by ${standup.postBy})` : "";
      posting = true;
      await sendChat(chat, target, {
        // Names as plain text (#93 review): no chat mentions or links from a GitLab name.
        text: `Standup: still waiting on ${namesList(late.map((m) => chatSafe(m.name)))}${due}.`,
      });
      sent += 1;
    } catch (err) {
      console.warn(`Chat reminder for ${roster.groupPath} failed:`, String(err));
      // Given back only when it failed before posting (#93 review): a post that failed may
      // have reached the chat (a timeout after it was taken), and one refused (a deleted
      // webhook) would be refused every minute. A missed reminder beats a repeated one.
      if (claimed && !posting) {
        await store.releaseChatReminder(roster.groupId, claimed).catch(() => undefined);
      }
    }
  }
  return sent;
}
