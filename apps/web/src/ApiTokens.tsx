import {
  type ApiToken,
  ApiTokensResponseSchema,
  CreatedApiTokenSchema,
  type TokenScope,
} from "@openrituals/shared";
import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { fetchParsed, send } from "./api.js";

/**
 * Copies text (#526): with the clipboard where the browser allows it, else by selecting the field
 * and copying (plain HTTP on a hostname has no clipboard API). False when neither works.
 */
export async function copyText(
  text: string,
  field: Pick<HTMLInputElement, "focus" | "select"> | null,
  nav: { clipboard?: Pick<Clipboard, "writeText"> } = navigator,
  doc: Pick<Document, "execCommand"> = document,
): Promise<boolean> {
  try {
    if (nav.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (no permission, not focused): try the field instead.
  }
  if (!field) return false;
  field.focus();
  field.select();
  try {
    return doc.execCommand("copy");
  } catch {
    return false;
  }
}

/** What each level lets a token do, in words; read is always included. */
const LEVELS: { value: TokenScope; name: string; detail: string }[] = [
  {
    value: "read",
    name: "Read only",
    detail: "See what you can see: sprints, standups, availability.",
  },
  {
    value: "write:drafts",
    name: "Read and change things in OpenRituals",
    detail:
      "Also post standups, add time off, edit plans. Anything for GitLab or chat waits in your Inbox for approval, if your team lets agents do it at all.",
  },
  {
    value: "write:direct",
    name: "Also write to GitLab and chat",
    detail:
      "Also comment on tickets, create issues, commit plans and post to chat, at once, as you, where your team allows it; otherwise it waits in your Inbox, or isn't allowed.",
  },
];

const SCOPE_NAME: Record<TokenScope, string> = {
  read: "read",
  "write:drafts": "write in OpenRituals",
  "write:direct": "write to GitLab and chat",
};

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** When a token can be set to expire; Never only where the instance allows it (#522). */
export function expiryChoices(neverAllowed: boolean) {
  return [
    { value: "30", label: "30 days" },
    { value: "90", label: "90 days" },
    { value: "365", label: "1 year" },
    ...(neverAllowed ? [{ value: "never", label: "Never" }] : []),
  ];
}

/** "expires 1 Mar 2027", or "never expires" (#522). */
export function expiryText(expiresAt: string | null) {
  return expiresAt ? `expires ${day(expiresAt)}` : "never expires";
}

/**
 * Settings → API tokens (#30): personal tokens for agents and scripts. Each acts as you, never
 * with more than you can see in GitLab; it's shown once and can be revoked any time.
 */
export function ApiTokensCard() {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [neverAllowed, setNeverAllowed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState("");
  const createButton = useRef<HTMLButtonElement>(null);

  const load = useCallback(() => {
    setError(null);
    fetchParsed("/api/v1/tokens", (v) => ApiTokensResponseSchema.parse(v))
      .then((v) => {
        setTokens(v.tokens);
        setNeverAllowed(v.neverExpireAllowed);
      })
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  const revoke = async (t: ApiToken) => {
    if (!window.confirm(`Revoke "${t.name}"? Anything using it stops working at once.`)) return;
    setError(null);
    try {
      await send("DELETE", `/api/v1/tokens/${t.id}`);
      setStatus(`Revoked "${t.name}".`);
      load();
      createButton.current?.focus();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section
      aria-labelledby="tokens-h"
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4"
    >
      <h3 id="tokens-h" className="font-bold">
        API tokens
      </h3>
      <p className="text-[13px] text-muted-foreground">
        Your own keys, for agents and scripts to use OpenRituals as you through the{" "}
        <a href="/docs" className="text-primary underline">
          API
        </a>
        . A token's level is the most its agent can do; the team's agent rules above can still make
        a write wait for your approval, or not allow it. A token never sees more than you can in
        GitLab, and stops when you revoke it or have no sign-in left.
      </p>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      <p aria-live="polite" className="sr-only">
        {status}
      </p>
      {!tokens && !error && <p className="text-muted-foreground">Loading…</p>}
      {tokens && tokens.length === 0 && (
        <p className="text-sm text-muted-foreground">No tokens yet.</p>
      )}
      {tokens && tokens.length > 0 && (
        <ul className="flex flex-col">
          {tokens.map((t) => (
            <li
              key={t.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-muted py-2 last:border-0"
            >
              <div className="flex min-w-0 flex-[1_1_200px] flex-col">
                <span className="font-semibold break-words">{t.name}</span>
                <span className="text-xs text-muted-foreground">
                  {t.scopes.map((s) => SCOPE_NAME[s]).join(", ")} · {expiryText(t.expiresAt)} ·{" "}
                  {t.lastUsedAt ? `last used ${day(t.lastUsedAt)}` : "never used"}
                </span>
              </div>
              <Button variant="outline" onClick={() => void revoke(t)}>
                Revoke<span className="sr-only"> {t.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        ref={createButton}
        variant="outline"
        className="self-start"
        onClick={() => setCreating(true)}
      >
        Create a token
      </Button>
      {creating && (
        <CreateTokenDialog
          neverAllowed={neverAllowed}
          onClose={(made) => {
            setCreating(false);
            if (made) load();
            createButton.current?.focus();
          }}
        />
      )}
    </section>
  );
}

function CreateTokenDialog({
  neverAllowed,
  onClose,
}: {
  /** Whether this instance offers Never (#522). */
  neverAllowed: boolean;
  onClose: (made: boolean) => void;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [level, setLevel] = useState<TokenScope>("read");
  const [days, setDays] = useState("90");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  const secretField = useRef<HTMLInputElement>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const made = CreatedApiTokenSchema.parse(
        await send("POST", "/api/v1/tokens", {
          name,
          scopes: [level],
          expiresInDays: days === "never" ? null : Number(days),
        }),
      );
      setSecret(made.token);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(secret !== null)}>
      <DialogContent showCloseButton={!busy} className="sm:max-w-lg">
        {secret ? (
          <>
            <DialogHeader>
              <DialogTitle>Your new token</DialogTitle>
              <DialogDescription>
                Copy it now: it isn't shown again. Anyone with it acts as you, so keep it out of
                code and chats.
              </DialogDescription>
            </DialogHeader>
            <Label htmlFor={`${id}-secret`}>Token</Label>
            {/* Copy right beside it (#526), not down by Done. */}
            <div className="flex gap-2">
              <Input
                ref={secretField}
                id={`${id}-secret`}
                readOnly
                value={secret}
                className="min-h-11 font-mono text-xs"
                onFocus={(e) => e.target.select()}
              />
              <Button
                type="button"
                className="min-h-11 shrink-0"
                onClick={async () =>
                  setCopied((await copyText(secret, secretField.current)) ? "copied" : "failed")
                }
              >
                {copied === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied === "copied" ? "Copied" : "Copy token"}
              </Button>
            </div>
            {copied === "failed" && (
              <p role="alert" className="text-sm text-warn-ink">
                Your browser didn't let us copy it. The token is selected: press Ctrl+C (⌘C on a
                Mac) to copy it.
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              Send it as <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>.
            </p>
            <p aria-live="polite" className="sr-only">
              {copied === "copied" ? "Token copied." : ""}
            </p>
            <DialogFooter className="gap-2">
              <Button onClick={() => onClose(true)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <DialogHeader>
              <DialogTitle>Create an API token</DialogTitle>
              <DialogDescription>
                It acts as you, never with more than you can see in GitLab.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input
                id={`${id}-name`}
                required
                maxLength={60}
                placeholder="E.g. Claude Code on my laptop"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-semibold">What it may do</legend>
              <RadioGroup value={level} onValueChange={(v) => setLevel(v as TokenScope)}>
                {LEVELS.map((l) => (
                  <Label
                    key={l.value}
                    htmlFor={`${id}-${l.value}`}
                    className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-md border border-input p-2.5 font-normal"
                  >
                    <RadioGroupItem id={`${id}-${l.value}`} value={l.value} className="mt-0.5" />
                    <span className="flex flex-col gap-0.5">
                      <span className="font-semibold">{l.name}</span>
                      <span className="text-xs text-muted-foreground">{l.detail}</span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-days`}>Expires after</Label>
              <select
                id={`${id}-days`}
                className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                value={days}
                onChange={(e) => setDays(e.target.value)}
              >
                {expiryChoices(neverAllowed).map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            {error && (
              <p role="alert" className="text-sm text-warn-ink">
                {error}
              </p>
            )}
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onClose(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Creating…" : "Create token"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
