import { z } from "zod";

/**
 * What's new in OpenRituals (#511), as we go: each change people would notice adds an entry at
 * the top, in plain words for the people using it. Ids never change once released.
 */
export interface WhatsNewEntry {
  /** Unique and stable, e.g. "2026-12-09-longer-standups". */
  id: string;
  /** The day it reached the app, YYYY-MM-DD. */
  date: string;
  title: string;
  /** A sentence or two: what changed and where to find it. */
  text: string;
  /** Where in the app: "Today", "Standup", "Settings"… */
  area: string;
}

/** Newest first. */
export const WHATS_NEW: readonly WhatsNewEntry[] = [
  {
    id: "2027-01-03-markdown-files",
    date: "2027-01-03",
    title: "Markdown files open in the app",
    text: "Press an attached .md file to read it as a formatted page, with its headings and tables, or to present it on your turn at the session. Add one under Review, Your tickets, Your notes to present. It works in standups and the team conversation too.",
    area: "Review",
  },
  {
    id: "2027-01-02-plan-to-do-label",
    date: "2027-01-02",
    title: "Planning a ticket changes its status to To Do",
    text: "Writing the plan to GitLab now changes Backlog to To Do on the tickets you planned, and back again on ones you take out. Started tickets keep their status, and the preview shows each change first.",
    area: "Planning",
  },
  {
    id: "2027-01-02-epic-and-closing-checks",
    date: "2027-01-02",
    title: "Two more status checks on the Roadmap",
    text: "The list above the chart now has epics in progress with nobody assigned, and tickets closed as not needed with no comment saying why, naming who closed them. Tickets with a label you'd set as never checked count as epics here; turn either check off in Settings, Sprints.",
    area: "Roadmap",
  },
  {
    id: "2027-01-02-notes-to-present",
    date: "2027-01-02",
    title: "Notes and files for your turn at the session",
    text: "On Review, under Your tickets, write what you want to say and attach screenshots, slides or other files. They show at the top of your turn at Each person's work.",
    area: "Review",
  },
  {
    id: "2027-01-02-status-checks",
    date: "2027-01-02",
    title: "Each ticket's status on the Roadmap, and what to fix",
    text: "Tickets show their status as your team labels it, such as Draft, To Do or Review, with Blocked beside it. Above the chart, the Roadmap lists tickets whose status doesn't fit, such as In progress but in no sprint, and says what to do. Leads can change the labels and the checks in Settings. A new guide says what each status means; the Roadmap and Retro pages link to it.",
    area: "Roadmap",
  },
  {
    id: "2027-01-02-box-in-every-sprint",
    date: "2027-01-02",
    title: "Write to the team from any sprint's conversation",
    text: "The box to write in no longer disappears when you choose an earlier sprint. A new message goes to the current sprint, and you're taken there; a reply stays with what it answers.",
    area: "Team conversation",
  },
  {
    id: "2027-01-02-undated-in-rows",
    date: "2027-01-02",
    title: "Tickets with no dates are in their person's row on the roadmap",
    text: "A ticket that lacks the date to draw it by is now in its person's row with the rest, saying which date to set in GitLab, instead of in a list under the chart.",
    area: "Roadmap",
  },
  {
    id: "2027-01-02-quoted-replies",
    date: "2027-01-02",
    title: "Replies in the team conversation work like Telegram",
    text: "Press Reply and write in the box at the bottom. Your answer arrives as the newest message, showing what it answers; press that to go to it. Messages are now all in the order they were written.",
    area: "Team conversation",
  },
  {
    id: "2027-01-02-no-footer",
    date: "2027-01-02",
    title: "No more line at the bottom of every page",
    text: "The version, GitLab's address, the API docs and Install the app are now in Settings, under GitLab & about.",
    area: "Settings",
  },
  {
    id: "2027-01-02-conversation-one-card",
    date: "2027-01-02",
    title: "More room in the team conversation",
    text: "The sprint picker now sits in the conversation itself, beside the pinned messages. The character count shows beside Post, only when you're getting close to the limit.",
    area: "Team conversation",
  },
  {
    id: "2027-01-02-chat-bubbles",
    date: "2027-01-02",
    title: "The team conversation reads like a chat app",
    text: "Messages are compact bubbles, so many more fit on the screen. Press the three dots beside one to react, reply, set a reminder, pin, edit or delete. And the Get ready card on Today now says clearly when to finish your checklist by.",
    area: "Team conversation, Today",
  },
  {
    id: "2027-01-02-conversation-room",
    date: "2027-01-02",
    title: "More room to read the team conversation",
    text: "Messages get more of the window, and never less than about half of it. A pinned message takes one line: press it to go to the message. The box to write in grows as you type.",
    area: "Team conversation",
  },
  {
    id: "2027-01-02-agent-tools",
    date: "2027-01-02",
    title: "Agents can do two more things for you",
    text: "Your agent can tell the team how the last retro's actions went, once you've told it, and add, change or remove team events on the Calendar.",
    area: "Agents",
  },
  {
    id: "2027-01-02-working-days",
    date: "2027-01-02",
    title: "Working days beside each name on Availability",
    text: "Who's in now has each person's working days for the sprint right after their name, with how many they declared and how many are off. The name and the count stay in view as you scroll across the days.",
    area: "Availability",
  },
  {
    id: "2027-01-02-needs-you",
    date: "2027-01-02",
    title: "What needs you stands out on Today",
    text: "Today now opens with a banner that says how many things need you and what they are. It's red when something is late. The Get ready card folds from its heading, and says when the session is and when to finish by.",
    area: "Today",
  },
  {
    id: "2027-01-02-event-halves",
    date: "2027-01-02",
    title: "Team events for half a day, and ones nobody works during",
    text: "A team event on the Calendar can be for the morning or the afternoon. Leads can tick that nobody works during it, such as an offsite: it then counts as time off for the whole team, and shows on the roadmap.",
    area: "Calendar",
  },
  {
    id: "2027-01-02-half-day-holidays",
    date: "2027-01-02",
    title: "Public holidays on the roadmap, and half days for everyone",
    text: "The roadmap names public holidays, and shades them in its day columns. Leads can add a day off for everyone by hand in Settings, whole or half, such as working only the morning of New Year's Eve; a half day counts as half in capacity.",
    area: "Roadmap, Settings",
  },
  {
    id: "2027-01-02-last-action-cards",
    date: "2027-01-02",
    title: "See the card behind each of the last retro's actions",
    text: "In Get ready and at the retro, each action from the last retro shows the whole card it was agreed on, even when it was carried over, with who created it and who it's assigned to.",
    area: "Get ready, Retro",
  },
  {
    id: "2027-01-02-audit-retro-cards",
    date: "2027-01-02",
    title: "Anonymous retro cards stay anonymous in the audit log",
    text: "The team's audit log still lists changes to retro cards, but no longer says who made them, unless they're your own.",
    area: "Retro, Audit log",
  },
  {
    id: "2027-01-02-last-actions-answers",
    date: "2027-01-02",
    title: "Say beforehand how the last retro's actions went",
    text: "Get ready now lists every action from the last retro. Say whether each got done, with a note if you like, and the retro shows who said what, so the team can go straight to what to do about it.",
    area: "Get ready, Retro",
  },
  {
    id: "2027-01-02-agent-retro-cards",
    date: "2027-01-02",
    title: "Your agent can add retro cards for you",
    text: "Ask an agent you've connected to OpenRituals to add a retro card, and it goes on the board as yours. It can also read the retro as you see it, and take back a card of yours.",
    area: "Retro",
  },
  {
    id: "2027-01-02-retro-what-happened",
    date: "2027-01-02",
    title: "What happened in the sprint, for your retro cards",
    text: "While writing retro cards, the sprint's numbers are now under \"What happened in\" your sprint, with questions to think about. Open a question to see what's behind it and start a card from it.",
    area: "Retro",
  },
  {
    id: "2027-01-02-roadmap-dates-links",
    date: "2027-01-02",
    title: "Readable dates on a long roadmap, and links that keep your view",
    text: "When the days are too narrow for every date, the roadmap labels each Monday and today. Your filters also stay in the address when you leave the roadmap and come back, so a copied link opens the same view.",
    area: "Roadmap",
  },
  {
    id: "2027-01-02-roadmap-person",
    date: "2027-01-02",
    title: "One person's roadmap, and a clearer chart",
    text: "Choose a name next to the roadmap's filters to see only that person's tickets and time off. Tickets are now flat bars over the days they span, and today is marked on its date.",
    area: "Roadmap",
  },
  {
    id: "2027-01-02-roadmap-health-refresh",
    date: "2027-01-02",
    title: "The Roadmap and Health keep up with GitLab",
    text: "Change a ticket in GitLab, come back to the Roadmap or Health, and it updates by itself, as Get ready and the Calendar do.",
    area: "Roadmap",
  },
  {
    id: "2027-01-02-checklist-banner",
    date: "2027-01-02",
    title: "Today warns you when the session is close",
    text: "If your Get ready checklist isn't done by your last working day before the session, it comes first on Today with its deadline in yellow. On the day of the session, it turns red. That ends once everything's done or you say you're ready.",
    area: "Today",
  },
  {
    id: "2027-01-02-own-working-days",
    date: "2027-01-02",
    title: "Get ready opens by your own working days",
    text: "The checklist counts back in days you actually work. Leave, public holidays and days you don't work are skipped, so if you're away just before the session, you see it before you go. It shows on days off too once it's open.",
    area: "Get ready",
  },
  {
    id: "2027-01-02-get-ready-refresh",
    date: "2027-01-02",
    title: "Get ready and the Calendar keep up with GitLab",
    text: "Change a ticket or a sprint in GitLab, come back to Get ready or the Calendar, and it updates by itself. No need to reload or wait.",
    area: "Get ready",
  },
  {
    id: "2026-12-30-roadmap-days",
    date: "2026-12-30",
    title: "See what someone worked on, day by day",
    text: "On the roadmap, choose someone's name to read their sprint day by day, from their standups. Under the chart, Still to come lists the open tickets nobody has started, by person.",
    area: "Roadmap",
  },
  {
    id: "2026-12-30-roadmap-everyone",
    date: "2026-12-30",
    title: "Everyone is on the roadmap",
    text: "By person, the roadmap now has a row for everyone on the team, with their time off, even when they have no tickets to draw; the row says why. It opens on the whole sprint, finished tickets included; choose Incomplete or Completed to see only those.",
    area: "Roadmap",
  },
  {
    id: "2026-12-30-roadmap-visibility",
    date: "2026-12-30",
    title: "Clearer roadmap",
    text: "Finished tickets on the roadmap are green, so they no longer fade into the weekend shading. The buttons above the chart that need action (overdue, missing dates or status, not started) turn orange with a warning sign when there's something to do.",
    area: "Roadmap",
  },
  {
    id: "2026-12-30-easier-help",
    date: "2026-12-30",
    title: "Offering help is easier to find",
    text: 'Under an update asking for help, I\'ll help now sits right beside "Nobody has offered to help yet". Replying to such an update also offers help, unless you untick "I\'m helping with this" under the box.',
    area: "Standup",
  },
  {
    id: "2026-12-24-light-on-phones",
    date: "2026-12-24",
    title: "Light theme works on phones that darken websites",
    text: "On a phone whose browser darkens websites in dark mode (as Chrome on Android can), choosing Light showed the app dark anyway. It now shows light.",
    area: "Everywhere",
  },
  {
    id: "2026-12-22-prominent-blockers",
    date: "2026-12-22",
    title: "Blockers stand out",
    text: 'On the standup page, anyone whose update names a blocker is listed at the top with a red Blocked tag, whatever their status, and the blocker is their one-line summary. In the update, the blocker comes first, in a coloured box, and teammates can offer help as on amber or red. In the team chat, a blocker is the first line. Writing "None" or "n/a" doesn\'t count as a blocker.',
    area: "Standup",
  },
  {
    id: "2026-12-19-roomier-conversation",
    date: "2026-12-19",
    title: "More room for the team conversation",
    text: "The conversation's page and pop-up drop their heading and labels, the messages take all the height that's left, and Attach, Refine and Post sit on one row under the box, so writing and reading need no extra scrolling.",
    area: "Team conversation",
  },
  {
    id: "2026-12-19-conversation-notice",
    date: "2026-12-19",
    title: "New team messages are hard to miss",
    text: "When someone writes to the team while you're on another page, a notice shows who wrote and how their message starts, with a button to open the conversation. The sidebar's Team conversation shows how many are new, and the page no longer scrolls into empty space below the conversation.",
    area: "Team conversation",
  },
  {
    id: "2026-12-18-conversation-page",
    date: "2026-12-18",
    title: "The team conversation has its own page, and a button on every other one",
    text: "The team conversation moved from Today and Standup to Sprint → Team conversation. On every other page, the round button at the bottom right opens it in a pop-up and shows how many new messages others have written. A message you've started writing stays when you close it, and you can read an earlier sprint's conversation on the page.",
    area: "Sprint, Today, Standup",
  },
  {
    id: "2026-12-18-own-messages",
    date: "2026-12-18",
    title: "Your own messages stand out",
    text: "In the team conversation, your messages and replies now sit to the right in a tinted card marked You, as in a chat app, so they're easy to pick out from everyone else's.",
    area: "Standup, Today",
  },
  {
    id: "2026-12-18-one-inbox",
    date: "2026-12-18",
    title: "Notifications are now in the Inbox",
    text: "The Inbox holds everything for you: drafts waiting for your approval at the top, when there are any, then your notifications. A notification is read when you open it or mark it read, and you can mark one unread to come back to it later. Mark all as read clears them at once.",
    area: "Inbox",
  },
  {
    id: "2026-12-18-late-to-person",
    date: "2026-12-18",
    title: "Late notices can be turned off",
    text: "Teams with a standup deadline can choose, in Settings → Standups, not to send each person a late notification. People who haven't posted are still shown as late.",
    area: "Settings, Notifications",
  },
  {
    id: "2026-12-18-slack-app",
    date: "2026-12-18",
    title: "Post to Slack through a Slack app",
    text: "Leads can connect a Slack app in Settings → Standups → Team chat, instead of a webhook. Standups and the chat reminder are then posted by the app, which later lets OpenRituals mention people and reply in threads.",
    area: "Settings",
  },
  {
    id: "2026-12-17-conversation-panel",
    date: "2026-12-17",
    title: "The team conversation in a panel",
    text: "Messages now scroll in their own panel, opened at the newest, with the box to write in right below. Older messages load when you ask, long threads fold, and a button takes you to new messages.",
    area: "Today, Standup",
  },
  {
    id: "2026-12-17-due-date-means",
    date: "2026-12-17",
    title: "Due dates can mean the day a ticket was finished",
    text: "For teams that don't plan due dates: choose it in Settings → Sprints. Open tickets then need no due date and are never overdue, and the Roadmap draws them from their start date to today.",
    area: "Roadmap, Planning, Health",
  },
  {
    id: "2026-12-17-notifications-in-view",
    date: "2026-12-17",
    title: "Notifications always in view",
    text: "Notifications and Inbox, with their counts, now stay in view at the bottom of the sidebar, below your profile, instead of at the end of the page list.",
    area: "Notifications",
  },
  {
    id: "2026-12-17-unestimated",
    date: "2026-12-17",
    title: "Tickets with no estimate are flagged",
    text: "A ticket in the sprint with no time estimate is flagged on Health a few hours after it's created (4 by default), and its assignee sees it as a to-do on Today. Leads can change the hours, or turn it off, in Settings → Health signals.",
    area: "Health, Today",
  },
  {
    id: "2026-12-13-conversation-later-days",
    date: "2026-12-13",
    title: "The team conversation on later days",
    text: "Going to a later day on Today, working or not, now keeps the team conversation below the day, and a message you're writing stays as you move between days.",
    area: "Today",
  },
  {
    id: "2026-12-13-bare-refs",
    date: "2026-12-13",
    title: "#12 and !34 link in more places",
    text: "A bare #12 or !34 now links in team messages, replies and comments too: to the one project the same message names (core!34, or a GitLab link into it).",
    area: "Team conversation, Standup",
  },
  {
    id: "2026-12-13-copy-token",
    date: "2026-12-13",
    title: "Copy a new token in one click",
    text: "A new API token now has a Copy token button right beside it. Settings → Agents also explains its two parts: the team's agent rules, set by leads, and your own tokens. An agent acts at once only when both allow it.",
    area: "Settings",
  },
  {
    id: "2026-12-11-tokens-never-expire",
    date: "2026-12-11",
    title: "API tokens that never expire",
    text: "Where your instance allows it, an API token for an agent can be set to never expire, in Settings → Agents → API tokens. It still never sees more than you can, and stops when you revoke it.",
    area: "Settings",
  },
  {
    id: "2026-12-10-pinned-messages",
    date: "2026-12-10",
    title: "Pin messages in the team conversation",
    text: "Use the pin on a team conversation message to keep it at the top for everyone, across sprints: files to review, a decision, how to run the demo. Go to message takes you to it. Leads can let only leads pin, in Settings → Standups.",
    area: "Team conversation, Settings",
  },
  {
    id: "2026-12-10-remind-me",
    date: "2026-12-10",
    title: "Remind me",
    text: "Use the bell on a standup update, a reply or a team message to be reminded about it later: in an hour, tomorrow morning, next Monday, or a time you pick. Only you see your reminders; they come back as a notification, and Notifications lists the upcoming ones.",
    area: "Standup, Team conversation, Notifications",
  },
  {
    id: "2026-12-10-review-requests",
    date: "2026-12-10",
    title: "Merge requests to review, on Today",
    text: "Today lists the merge requests in your team's group where you're a reviewer: the ones waiting on you first, longest asked first, with who wrote them and whether threads or conflicts are open. Ones you've reviewed that are still open are folded underneath.",
    area: "Today",
  },
  {
    id: "2026-12-09-attachments",
    date: "2026-12-09",
    title: "Attach files",
    text: "Where your instance has file storage and your team has attachments on, attach screenshots, logs and documents to your standup, replies and comments, and the team conversation: Attach a file by the box, or paste or drop it in. Images show as pictures. Leads set the limits in Settings → Attachments.",
    area: "Standup, Team conversation, Settings",
  },
  {
    id: "2026-12-09-any-day",
    date: "2026-12-09",
    title: "Go to any day, and post on a day off",
    text: "The arrows and the date box on Today and Standup now reach two weeks ahead whatever days you work. On a day you don't work, Write one anyway writes an update that posts on that day.",
    area: "Today, Standup",
  },
  {
    id: "2026-12-09-whats-new",
    date: "2026-12-09",
    title: "What's new",
    text: "This panel: changes to the app since you were last here. Open it any time from the menu under your name, or from Notifications.",
    area: "Everywhere",
  },
  {
    id: "2026-12-09-refine",
    date: "2026-12-09",
    title: "Refine your replies and team messages",
    text: "Replies, comments and team conversation messages have a Refine button that suggests a clearer version with the team's model. Nothing is posted until you post.",
    area: "Standup, Team conversation",
  },
  {
    id: "2026-12-09-spacing",
    date: "2026-12-09",
    title: "Easier to read",
    text: "More space between paragraphs in updates, replies and the team conversation.",
    area: "Standup, Team conversation",
  },
  {
    id: "2026-12-09-longer-standups",
    date: "2026-12-09",
    title: "Longer standups and replies, with a count",
    text: "Done, Doing next and Blockers take up to 10,000 characters, notes 20,000, and replies 5,000. Each field shows how much you've written and turns red at its limit.",
    area: "Standup",
  },
  {
    id: "2026-12-09-chat-reminder",
    date: "2026-12-09",
    title: "Standup reminder in the team chat",
    text: "A lead can set a time for one message in the team's chat naming who hasn't posted yet (Settings → Standups).",
    area: "Settings",
  },
  {
    id: "2026-12-09-reminder-offer",
    date: "2026-12-09",
    title: "Reminders in your browser, in one click",
    text: "Today offers a standup reminder in this browser, where the app is served over https. You can dismiss the offer.",
    area: "Today",
  },
  {
    id: "2026-12-09-conversation-on-today",
    date: "2026-12-09",
    title: "The team conversation is on Today",
    text: "The team conversation now sits below Team today on your Today page too.",
    area: "Today",
  },
  {
    id: "2026-12-09-tickets-in-standups",
    date: "2026-12-09",
    title: "Name the ticket for your standup",
    text: "Each update names the ticket for what got done and what's next. For work without one, like a meeting, posting asks and you can post it as not on a ticket.",
    area: "Standup",
  },
  {
    id: "2026-12-08-catch-up",
    date: "2026-12-08",
    title: "Pages keep up by themselves",
    text: "An open page catches up with GitLab on its own, so a closed sprint or a new ticket shows without reloading.",
    area: "Everywhere",
  },
  {
    id: "2026-12-08-write-ahead",
    date: "2026-12-08",
    title: "Write your update for a later day",
    text: "Use the arrows by the date to go to a later day you work and write its update ahead. It posts when that day starts.",
    area: "Standup",
  },
];

/** How far back someone new is shown: not the whole history. */
export const WHATS_NEW_NEW_PERSON_DAYS = 14;

export const WhatsNewEntrySchema = z
  .object({
    id: z.string(),
    date: z.iso.date(),
    title: z.string(),
    text: z.string(),
    area: z.string(),
    seen: z.boolean().meta({ description: "You've seen it (marked with Got it)" }),
  })
  .meta({ id: "WhatsNewEntry" });

export const WhatsNewSchema = z
  .object({
    entries: z.array(WhatsNewEntrySchema).meta({ description: "Newest first" }),
    unseen: z.number().int().meta({ description: "How many you haven't seen" }),
  })
  .meta({ id: "WhatsNew" });
export type WhatsNew = z.infer<typeof WhatsNewSchema>;

export const WhatsNewSeenSchema = z
  .object({
    ids: z
      .array(z.string().min(1).max(100))
      .min(1)
      .max(500)
      .meta({ description: "The entries you've seen, e.g. those the panel showed" }),
  })
  .meta({ id: "WhatsNewSeen" });

/**
 * Which entries are unseen (#511): those not marked seen. Someone who has marked none sees only
 * the 14 days before the newest entry, not the whole history; from the newest entry rather than
 * today, so an instance that upgrades late still shows them.
 */
export function unseenEntries(
  entries: readonly WhatsNewEntry[],
  seen: ReadonlySet<string>,
): Set<string> {
  if (seen.size === 0) {
    const newest = entries.reduce((m, e) => (e.date > m ? e.date : m), "");
    if (!newest) return new Set();
    const from = new Date(`${newest}T00:00:00Z`);
    from.setUTCDate(from.getUTCDate() - WHATS_NEW_NEW_PERSON_DAYS);
    const cut = from.toISOString().slice(0, 10);
    return new Set(entries.filter((e) => e.date > cut).map((e) => e.id));
  }
  return new Set(entries.filter((e) => !seen.has(e.id)).map((e) => e.id));
}
