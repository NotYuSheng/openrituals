import { RetroSection } from "./Retro.js";

/** Rituals: the retro now; the sprint session agenda (#28) joins it. */
export function RitualsPage({ group }: { group: string }) {
  return (
    <section aria-labelledby="rituals-h" style={{ marginTop: 32 }}>
      <h2 id="rituals-h" style={{ fontSize: 20 }}>
        Rituals
      </h2>
      {group ? <RetroSection key={group} group={group} /> : <p>Choose a GitLab group above.</p>}
    </section>
  );
}
