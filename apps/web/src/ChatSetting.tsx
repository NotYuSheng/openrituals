import { SLACK_CHANNEL, type TeamIntegrations, TeamIntegrationsSchema } from "@openrituals/shared";
import { useContext, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { send } from "./api.js";
import { DocsUrlContext } from "./GuideLink.js";
import { useReportDirty } from "./SettingsFields.js";

/**
 * For leads: where the team's chat posts go (#88, #543). A Slack app when one is set, else an
 * incoming webhook. Both are secrets; the Slack bot token is never shown again once saved.
 */
export function ChatSetting({
  group,
  current,
  onSaved,
}: {
  group: string;
  current: TeamIntegrations;
  onSaved: (next: TeamIntegrations) => void;
}) {
  const id = useId();
  const docs = useContext(DocsUrlContext).replace(/\/*$/, "/");
  const [url, setUrl] = useState(current.chat.url ?? "");
  const [token, setToken] = useState("");
  const [channel, setChannel] = useState(current.slack.channel ?? "");
  useReportDirty(
    url.trim() !== (current.chat.url ?? "") ||
      token.trim() !== "" ||
      channel.trim() !== (current.slack.channel ?? ""),
  );
  const [status, setStatus] = useState("");
  const [slackStatus, setSlackStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const patch = async (body: Record<string, unknown>) =>
    TeamIntegrationsSchema.parse(
      await send("PATCH", `/api/v1/team-integrations?group=${encodeURIComponent(group)}`, body),
    );

  const saveHook = async (value: string | null) => {
    setStatus("");
    try {
      const next = await patch({ chatWebhookUrl: value });
      setStatus(
        !value
          ? "Removed."
          : next.slack.configured
            ? "Saved. It's used if the Slack app is removed."
            : "Saved. Standups can now be posted to the chat.",
      );
      if (!value) setUrl("");
      onSaved(next);
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  const saveSlack = async (remove: boolean) => {
    setSlackStatus("");
    if (!remove && token.trim() && !/^xoxb-[A-Za-z0-9-]+$/.test(token.trim())) {
      setSlackStatus(
        "That isn't a bot token: it starts with xoxb-. Copy the Bot User OAuth Token.",
      );
      return;
    }
    if (!remove && !SLACK_CHANNEL.test(channel.trim())) {
      setSlackStatus("Give the channel's ID, such as C0123ABCD (in the channel's details).");
      return;
    }
    setBusy(true);
    try {
      const next = await patch({
        slack: remove
          ? null
          : { channel: channel.trim(), ...(token.trim() && { botToken: token.trim() }) },
      });
      setToken("");
      // As saved: the server drops a leading #, so the form isn't left looking unsaved.
      setChannel(next.slack.channel ?? "");
      setSlackStatus(
        remove
          ? next.chat.configured
            ? "Removed. Posts go to the webhook again."
            : "Removed."
          : "Saved. Posts now go through the Slack app.",
      );
      onSaved(next);
    } catch (err) {
      setSlackStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const { slack } = current;
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${id}-h`} className="text-base font-bold">
          Team chat
        </h3>
        <p className="text-sm text-muted-foreground">
          Where standups and the chat reminder are posted. Only Maintainers and Owners see these
          settings.
        </p>
      </div>

      {slack.available && (
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold">Slack app</h4>
          <p className="text-sm text-muted-foreground">
            {slack.configured ? (
              <>
                Posting to <span className="font-medium text-foreground">{slack.channel}</span>
                {slack.workspace && (
                  <>
                    {" "}
                    in <span className="font-medium text-foreground">{slack.workspace}</span>
                  </>
                )}
                . The bot token is saved and isn't shown again; give a new one only to replace it.
              </>
            ) : (
              <>
                A Slack app posts as itself, and is used instead of the webhook below.{" "}
                <a
                  href={`${docs}slack.html#create-the-slack-app`}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="underline"
                >
                  How to create it<span className="sr-only"> (opens in a new tab)</span>
                </a>
                .
              </>
            )}
          </p>
          <form
            className="flex flex-col gap-2 sm:max-w-xl"
            onSubmit={(e) => {
              e.preventDefault();
              void saveSlack(false);
            }}
          >
            <Label htmlFor={`${id}-token`}>Bot token</Label>
            <Input
              id={`${id}-token`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={slack.configured ? "Saved (leave empty to keep it)" : "xoxb-…"}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              required={!slack.configured}
              className="bg-card"
            />
            <Label htmlFor={`${id}-channel`}>Channel ID</Label>
            <Input
              id={`${id}-channel`}
              spellCheck={false}
              placeholder="C0123ABCD"
              aria-describedby={`${id}-channel-hint`}
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              required
              className="bg-card"
            />
            <p id={`${id}-channel-hint`} className="text-xs text-muted-foreground">
              In Slack, open the channel's details: the ID is at the bottom. Invite the app to the
              channel too.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="outline" disabled={busy}>
                {busy ? "Checking with Slack…" : "Save"}
              </Button>
              {slack.configured && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => saveSlack(true)}
                >
                  Remove
                </Button>
              )}
            </div>
          </form>
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {slackStatus}
          </p>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {slack.available && <h4 className="text-sm font-semibold">Incoming webhook</h4>}
        <p className="text-sm text-muted-foreground">
          An incoming webhook address (Slack, Mattermost, Rocket.Chat and others that take Slack's
          format)
          {slack.configured ? ", used only when no Slack app is set." : "."}
        </p>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void saveHook(url.trim() || null);
          }}
        >
          <Label htmlFor={`${id}-url`} className="sr-only">
            Chat webhook address
          </Label>
          <Input
            id={`${id}-url`}
            type="url"
            inputMode="url"
            placeholder="https://chat.example.com/hooks/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            className="max-w-xl flex-1 bg-card"
          />
          <Button type="submit" variant="outline">
            Save
          </Button>
          {current.chat.url && (
            <Button type="button" variant="outline" onClick={() => saveHook(null)}>
              Remove
            </Button>
          )}
        </form>
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {status}
        </p>
      </div>
    </section>
  );
}
