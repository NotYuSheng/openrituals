import { type Meta, MetaSchema } from "@openrituals/shared";
import { useEffect, useState } from "react";

type State = { kind: "loading" } | { kind: "ok"; meta: Meta } | { kind: "error"; message: string };

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    fetch("/api/v1/meta")
      .then((res) => {
        if (!res.ok) throw new Error(`API returned ${res.status}`);
        return res.json();
      })
      .then((json) => setState({ kind: "ok", meta: MetaSchema.parse(json) }))
      .catch((err: unknown) =>
        setState({ kind: "error", message: err instanceof Error ? err.message : String(err) }),
      );
  }, []);

  return (
    <main
      style={{
        fontFamily: "system-ui, sans-serif",
        maxWidth: 640,
        margin: "48px auto",
        padding: "0 16px",
      }}
    >
      <h1>OpenRituals</h1>
      <p>
        Open-source sprint rituals for GitLab teams. Nothing to see yet: this page checks the API.
      </p>
      {state.kind === "loading" && <p>Checking the API…</p>}
      {state.kind === "error" && <p role="alert">API not reachable: {state.message}</p>}
      {state.kind === "ok" && (
        <dl>
          <dt>API version</dt>
          <dd>{state.meta.version}</dd>
          <dt>GitLab</dt>
          <dd>{state.meta.gitlabUrl ?? "not configured"}</dd>
        </dl>
      )}
      <p>
        <a href="/docs">API docs</a> · <a href="/openapi.json">OpenAPI spec</a>
      </p>
    </main>
  );
}
