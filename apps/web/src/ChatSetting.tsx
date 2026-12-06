import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { send } from "./api.js";
import { useReportDirty } from "./SettingsFields.js";

/** For leads: the chat's incoming webhook (a secret: anyone with it can post). */
export function ChatSetting({
  group,
  current,
  onSaved,
}: {
  group: string;
  current: string | null;
  onSaved: (url: string | null) => void;
}) {
  const id = useId();
  const [url, setUrl] = useState(current ?? "");
  useReportDirty(url.trim() !== (current ?? ""));
  const [status, setStatus] = useState("");
  const save = async (value: string | null) => {
    setStatus("");
    try {
      await send("PATCH", `/api/v1/team-integrations?group=${encodeURIComponent(group)}`, {
        chatWebhookUrl: value,
      });
      setStatus(value ? "Saved. Standups can now be posted to the chat." : "Removed.");
      if (!value) setUrl("");
      onSaved(value);
    } catch (err) {
      setStatus((err as Error).message);
    }
  };
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
    >
      <h3 id={`${id}-h`} className="text-base font-bold">
        Team chat
      </h3>
      <p className="text-sm text-muted-foreground">
        An incoming webhook address (Slack, Mattermost, Rocket.Chat and others that take Slack's
        format). Only Maintainers and Owners see it.
      </p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save(url.trim() || null);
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
        {current && (
          <Button type="button" variant="outline" onClick={() => save(null)}>
            Remove
          </Button>
        )}
      </form>
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {status}
      </p>
    </section>
  );
}
