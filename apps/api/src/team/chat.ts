import { postWebhook as defaultPostWebhook, WebhookError } from "./fetch-ics.js";
import type { AvailabilityStore } from "./store.js";

/**
 * Where a team's chat posts go (#543): through its Slack app when one is set, else its
 * incoming webhook (Slack, Mattermost, Rocket.Chat and others that take Slack's format).
 */
export type ChatTarget =
  | { kind: "webhook"; url: string }
  | { kind: "slack"; token: string | null; channel: string };

/** Calls one Slack Web API method with a bot token; resolves with Slack's JSON answer. */
export type SlackApi = (
  method: string,
  token: string,
  body: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

/** Encrypts secrets at rest (the Sealer); none means a Slack token can't be kept. */
export interface Secrets {
  seal(plaintext: string): string;
  open(sealed: string): string | null;
}

/** What sending to a team's chat needs; all but the store have defaults or are optional. */
export interface ChatConnect {
  store?: Pick<AvailabilityStore, "chatWebhook" | "slackApp">;
  postWebhook?: (url: string, body: unknown) => Promise<void>;
  slack?: SlackApi;
  secrets?: Secrets;
}

/** Said when a team has nowhere to post. */
export const NO_CHAT = "This team has no chat set up";
/** A failed post as members who aren't leads see it: the detail can name the webhook's host. */
export const CHAT_FAILED = "The chat post failed; ask a lead to check the team's chat settings";

const SLACK_API = "https://slack.com/api/";
const SLACK_TIMEOUT_MS = 10_000;

/** Slack's error codes, as a lead can act on them. */
const SLACK_ERRORS: Record<string, string> = {
  not_in_channel: "The Slack app isn't in that channel: invite it there with /invite",
  channel_not_found: "Slack can't find that channel; check the channel ID",
  is_archived: "That Slack channel is archived",
  invalid_auth: "Slack refused the bot token; it may have been changed or the app removed",
  not_authed: "Slack refused the bot token; it may have been changed or the app removed",
  token_revoked: "The Slack bot token was revoked; reinstall the app and save the new one",
  token_expired: "The Slack bot token has expired; save a new one",
  account_inactive: "The Slack app was removed from the workspace",
  missing_scope: "The Slack app lacks a permission it needs (chat:write)",
  ratelimited: "Slack is limiting how often the app can post; try again in a minute",
  msg_too_long: "The message is too long for Slack",
};

/** A Slack error answer, as plain text. */
export const slackError = (code: unknown) =>
  `Slack refused the post: ${SLACK_ERRORS[String(code)] ?? String(code)}`;

/**
 * The default SlackApi: an https POST to slack.com with a time limit. Only Slack's own host is
 * ever called, with the token in the Authorization header, never in the URL.
 */
export const slackApi: SlackApi = async (method, token, body) => {
  let res: Response;
  try {
    res = await fetch(`${SLACK_API}${method}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json; charset=utf-8",
        "user-agent": "OpenRituals",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
  } catch (err) {
    const name = (err as Error).name;
    throw new WebhookError(
      name === "TimeoutError"
        ? "Slack took too long to answer"
        : `Could not reach Slack: ${(err as Error).message}`,
    );
  }
  if (res.status === 429) throw new WebhookError(slackError("ratelimited"));
  if (!res.ok) throw new WebhookError(`Slack answered HTTP ${res.status}`);
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    throw new WebhookError("Slack's answer couldn't be read (is a proxy in the way?)");
  }
};

/** The team's chat target, or null when it has neither a Slack app nor a webhook. */
export async function chatTarget(
  connect: ChatConnect & { store: Pick<AvailabilityStore, "chatWebhook" | "slackApp"> },
  groupId: number,
): Promise<ChatTarget | null> {
  const app = await connect.store.slackApp(groupId);
  if (app) {
    // A token sealed with another secret (the server's was changed) can't be used: null, so
    // the post fails saying so rather than falling back to a webhook the lead meant to replace.
    const token = connect.secrets?.open(app.token) ?? null;
    return { kind: "slack", token, channel: app.channel };
  }
  const url = await connect.store.chatWebhook(groupId);
  return url ? { kind: "webhook", url } : null;
}

/** Whether the team has somewhere to post, without opening any secret. */
export async function hasChat(
  store: Pick<AvailabilityStore, "chatWebhook" | "slackApp">,
  groupId: number,
): Promise<boolean> {
  return Boolean((await store.slackApp(groupId)) || (await store.chatWebhook(groupId)));
}

/**
 * Posts one message (Slack-compatible mrkdwn) to a chat target. Through a Slack app it can go
 * in a thread (threadTs), and resolves with the message's ts so later replies can thread
 * under it; a webhook gives no ts.
 */
export async function sendChat(
  connect: ChatConnect,
  target: ChatTarget,
  message: { text: string; threadTs?: string | null },
): Promise<{ ts: string | null }> {
  if (target.kind === "webhook") {
    await (connect.postWebhook ?? defaultPostWebhook)(target.url, { text: message.text });
    return { ts: null };
  }
  if (!target.token) {
    throw new WebhookError(
      "The saved Slack bot token can't be read (the server's secret changed); save it again",
    );
  }
  const answer = await (connect.slack ?? slackApi)("chat.postMessage", target.token, {
    channel: target.channel,
    text: message.text,
    ...(message.threadTs && { thread_ts: message.threadTs }),
    // Links in a standup stay links, without unfurled previews filling the channel.
    unfurl_links: false,
    unfurl_media: false,
  });
  if (answer.ok !== true) throw new WebhookError(slackError(answer.error));
  return { ts: typeof answer.ts === "string" ? answer.ts : null };
}

/** Slack answered, and refused the token: the lead's to fix, unlike Slack being unreachable. */
export class SlackTokenRefused extends WebhookError {}

/** Checks a bot token with Slack before it's saved; resolves with the workspace's name. */
export async function checkSlackToken(slack: SlackApi, token: string): Promise<string | null> {
  const answer = await slack("auth.test", token, {});
  if (answer.ok !== true) {
    const code = String(answer.error);
    throw new SlackTokenRefused(
      code === "invalid_auth" || code === "not_authed"
        ? "Slack doesn't accept that bot token; copy the Bot User OAuth Token (xoxb-…) again"
        : (SLACK_ERRORS[code] ?? `Slack refused the token: ${code}`),
    );
  }
  return typeof answer.team === "string" ? answer.team : null;
}
