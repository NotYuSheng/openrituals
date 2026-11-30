import { useState } from "react";
import { RetroSection } from "./Retro.js";
import { SessionSection } from "./Session.js";

type View = "session" | "retro";

/** Rituals: the sprint session (#28) and the retro board (#27). */
export function RitualsPage({ group }: { group: string }) {
  // Kept in ?view= so a link opens the same one.
  const [view, setView] = useState<View>(() =>
    new URLSearchParams(window.location.search).get("view") === "retro" ? "retro" : "session",
  );
  const choose = (v: View) => {
    setView(v);
    const q = new URLSearchParams(window.location.search);
    if (v === "retro") q.set("view", "retro");
    else q.delete("view");
    window.history.replaceState(null, "", `${window.location.pathname}?${q}`);
  };
  return (
    <section aria-labelledby="rituals-h" style={{ marginTop: 32 }}>
      <h2 id="rituals-h" style={{ fontSize: 20 }}>
        Rituals
      </h2>
      {!group && <p>Choose a GitLab group above.</p>}
      {group && (
        <>
          <div className="rm-segmented" role="radiogroup" aria-label="Ritual">
            {(["session", "retro"] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={view === v}
                className={view === v ? "is-on" : ""}
                onClick={() => choose(v)}
              >
                {v === "session" ? "Sprint session" : "Retro"}
              </button>
            ))}
          </div>
          {view === "session" && <SessionSection key={group} group={group} />}
          {view === "retro" && <RetroSection key={group} group={group} />}
        </>
      )}
    </section>
  );
}
