import { type LlmTest, LlmTestSchema, type TeamLlm, TeamLlmSchema } from "@openrituals/shared";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchParsed, send } from "./api.js";

/**
 * The team's own LLM connection for assistance (#202), on Settings for leads: provider,
 * endpoint, key (stored encrypted, never shown again), model picked from what the endpoint
 * offers, and a test. Without one, the instance's model is used.
 */
export function LlmConnectionCard({ group, className }: { group: string; className: string }) {
  const id = useId();
  const [view, setView] = useState<TeamLlm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState<"openai" | "anthropic">("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [model, setModel] = useState("");
  const [timeout, setTimeoutSeconds] = useState("120");
  const [test, setTest] = useState<LlmTest | null>(null);
  const [busy, setBusy] = useState<"test" | "save" | "clear" | null>(null);
  const [status, setStatus] = useState("");

  const fill = useCallback((v: TeamLlm) => {
    setView(v);
    setProvider(v.team?.provider ?? "openai");
    setBaseUrl(v.team?.baseUrl ?? "");
    setModel(v.team?.model ?? "");
    setTimeoutSeconds(String(v.team?.timeoutSeconds ?? 120));
    setApiKey("");
    setClearKey(false);
  }, []);
  useEffect(() => {
    setError(null);
    fetchParsed(`/api/v1/assist/connection?group=${encodeURIComponent(group)}`, (v) =>
      TeamLlmSchema.parse(v),
    )
      .then(fill)
      .catch((err: Error) => setError(err.message));
  }, [group, fill]);

  // Left out: the stored key stays; null: cleared; text: replaced.
  const key = () => (clearKey ? { apiKey: null } : apiKey.trim() ? { apiKey: apiKey.trim() } : {});
  const body = () => ({
    provider,
    baseUrl: baseUrl.trim(),
    ...key(),
    timeoutSeconds: Math.min(600, Math.max(5, Math.round(Number(timeout) || 120))),
  });
  const q = `?group=${encodeURIComponent(group)}`;
  const act = async (what: "test" | "save" | "clear") => {
    setBusy(what);
    setStatus("");
    setError(null);
    try {
      if (what === "test") {
        const t = LlmTestSchema.parse(
          await send("POST", `/api/v1/assist/connection/test${q}`, { ...body(), model }),
        );
        setTest(t);
        if (t.ok && !model && t.models[0]) setModel(t.models[0]);
      } else if (what === "save") {
        fill(
          TeamLlmSchema.parse(
            await send("PUT", `/api/v1/assist/connection${q}`, { ...body(), model: model.trim() }),
          ),
        );
        setStatus("Saved. Assistance uses this connection now.");
      } else {
        fill(TeamLlmSchema.parse(await send("DELETE", `/api/v1/assist/connection${q}`)));
        setTest(null);
        setStatus("Cleared. Assistance uses the instance's model, if it has one.");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!view && !error) return null;
  const using =
    view?.source === "team"
      ? `This team's own connection (${view.team?.model})`
      : view?.source === "instance"
        ? `The instance's model (${view.instance.model})`
        : "None: assistance is off until a model is connected";
  return (
    <section aria-labelledby={`${id}-h`} className={className}>
      <h3 id={`${id}-h`} className="text-lg font-bold">
        Assistance: LLM connection
      </h3>
      <p className="text-sm text-muted-foreground">
        The model behind ritual assistance. Set one for this team, or leave it to use the
        instance's. The key is stored encrypted and never shown again.
      </p>
      {view && (
        <p className="text-sm">
          <strong className="font-semibold">In use:</strong> {using}
        </p>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void act("save");
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-provider`}>Provider</Label>
          <select
            id={`${id}-provider`}
            className="h-11 rounded-md border border-input bg-card px-2 text-sm"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value === "anthropic" ? "anthropic" : "openai");
              setTest(null);
            }}
          >
            <option value="openai">OpenAI-compatible (OpenAI, vLLM, Ollama, LM Studio…)</option>
            <option value="anthropic">Anthropic</option>
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-url`}>Endpoint</Label>
          <Input
            id={`${id}-url`}
            type="url"
            required
            placeholder={
              provider === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1"
            }
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              setTest(null);
            }}
          />
          {view?.team?.keySet && baseUrl.trim() !== view.team.baseUrl && !apiKey && !clearKey && (
            <span className="text-xs text-warn-ink">
              A new endpoint needs the API key again: the stored one is only sent to its own.
            </span>
          )}
          {/* What this instance allows (#266): its LLM_ALLOW_PRIVATE setting. */}
          {view && (
            <span className="text-xs text-muted-foreground">
              {view.allowPrivate
                ? "This instance allows http:// and addresses on its own network, for a model you run yourself (Ollama, vLLM, LM Studio…). Over http the API key travels unencrypted, so prefer https:// when you can. Anyone who can change team settings can point the server at the instance's network; whoever runs it can set LLM_ALLOW_PRIVATE=false to allow only https:// on the public internet."
                : "https:// on the public internet only: this instance doesn't allow http:// or addresses on its own network (LLM_ALLOW_PRIVATE=false)."}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-key`}>API key</Label>
          <Input
            id={`${id}-key`}
            type="password"
            autoComplete="off"
            disabled={clearKey}
            placeholder={
              view?.team?.keySet
                ? "Stored; type a new one to replace it"
                : "If the endpoint needs one"
            }
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
              setTest(null);
            }}
          />
          {view?.team?.keySet && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(e) => setClearKey(e.target.checked)}
              />
              Remove the stored key
            </label>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-model`}>Model</Label>
            <Input
              id={`${id}-model`}
              required
              list={`${id}-models`}
              placeholder="Test to pick one, or type it"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <datalist id={`${id}-models`}>
              {(test?.models ?? []).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-timeout`}>Timeout (s)</Label>
            <Input
              id={`${id}-timeout`}
              type="number"
              min={5}
              max={600}
              value={timeout}
              onChange={(e) => setTimeoutSeconds(e.target.value)}
            />
          </div>
        </div>
        {test && (
          <p role="status" className={test.ok ? "text-sm text-ok-ink" : "text-sm text-warn-ink"}>
            {test.message}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={busy !== null || !baseUrl.trim()}
            onClick={() => void act("test")}
          >
            {busy === "test" ? "Testing…" : "Test connection"}
          </Button>
          <Button type="submit" className="min-h-11" disabled={busy !== null}>
            {busy === "save" ? "Saving…" : "Save"}
          </Button>
          {view?.source === "team" && (
            <Button
              type="button"
              variant="ghost"
              className="min-h-11"
              disabled={busy !== null}
              onClick={() => void act("clear")}
            >
              Use the instance's instead
            </Button>
          )}
        </div>
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {status}
        </p>
        {error && (
          <p role="alert" className="text-sm text-warn-ink">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
