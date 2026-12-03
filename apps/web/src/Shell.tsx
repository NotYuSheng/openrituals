import { type Meta, type TeamSettings, TeamSettingsSchema } from "@openrituals/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed } from "./api.js";
import { TeamSettingsDialog } from "./TeamSettings.js";

/** Team → Settings: the GitLab connection, and the team's settings for leads. */
export function SettingsPage({ group, meta }: { group: string; meta: Meta }) {
  const [settings, setSettings] = useState<{ value: TeamSettings; editable: boolean } | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    setSettings(null);
    setError(null);
    if (!group) return;
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) => {
      const o = v as { settings: unknown; editable?: unknown };
      return { value: TeamSettingsSchema.parse(o.settings), editable: Boolean(o.editable) };
    })
      .then((v) => n === seq.current && setSettings(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group]);
  useEffect(load, [load]);
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <section aria-labelledby="settings-h" style={{ marginTop: 24 }}>
      <h2 id="settings-h" style={{ fontSize: 20 }}>
        Settings
      </h2>
      <div className="settings-grid">
        <section className="settings-card" aria-labelledby="gl-h">
          <h3 id="gl-h">GitLab connection</h3>
          <dl>
            <dt>Instance</dt>
            <dd>
              <code>{meta.gitlabUrl ?? "not configured"}</code>
            </dd>
            <dt>Sign-in</dt>
            <dd>{meta.signIn.gitlab ? "OAuth app · working" : "not configured"}</dd>
            <dt>Group</dt>
            <dd>{group || "none chosen"}</dd>
            <dt>OpenRituals</dt>
            <dd>{meta.version}</dd>
          </dl>
        </section>
        <section className="settings-card" aria-labelledby="rules-h">
          <h3 id="rules-h">Team rules</h3>
          {error && <p role="alert">{error}</p>}
          {!group && <p className="hl-muted">Choose a team with the switcher at the top.</p>}
          {group && !settings && !error && <p>Loading…</p>}
          {settings && (
            <>
              <dl>
                <dt>Planning load limit</dt>
                <dd>{pct(settings.value.planning.loadLimit)}</dd>
                <dt>Spike cap</dt>
                <dd>
                  {settings.value.planning.spikeCapDays === null
                    ? "none"
                    : `${settings.value.planning.spikeCapDays} days`}
                </dd>
                <dt>Amber when past due</dt>
                <dd>{settings.value.rag.amberOverdueTickets} or more tickets</dd>
                <dt>Status labels</dt>
                <dd>{Object.values(settings.value.statusLabels).flat().slice(0, 6).join(", ")}</dd>
              </dl>
              {settings.editable ? (
                <button type="button" className="av-primary" onClick={() => setEditing(true)}>
                  Edit team settings
                </button>
              ) : (
                <p className="hl-muted">Maintainers and Owners can change these.</p>
              )}
            </>
          )}
        </section>
      </div>
      {editing && settings && (
        <TeamSettingsDialog
          group={group}
          settings={settings.value}
          onClose={(saved) => {
            setEditing(false);
            if (saved) load();
          }}
        />
      )}
    </section>
  );
}
