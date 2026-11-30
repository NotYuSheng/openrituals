import { EventEmitter } from "node:events";
import type { Sql } from "postgres";

/**
 * Tells everyone watching a retro that it changed. With Postgres, LISTEN/NOTIFY carries the
 * news between API instances; without it, an in-process emitter does. Messages carry only the
 * retro ID and version: clients read the state themselves, through the normal permissions.
 */
export interface RetroBus {
  publish(retroId: string, version: number): Promise<void>;
  /** Calls back on each change; returns an unsubscribe function. */
  subscribe(retroId: string, onChange: (version: number) => void): Promise<() => void>;
}

const CHANNEL = "openrituals_retro";

export class MemoryRetroBus implements RetroBus {
  readonly #events = new EventEmitter().setMaxListeners(0);
  async publish(retroId: string, version: number) {
    this.#events.emit(retroId, version);
  }
  async subscribe(retroId: string, onChange: (version: number) => void) {
    this.#events.on(retroId, onChange);
    return () => void this.#events.off(retroId, onChange);
  }
}

export class PgRetroBus implements RetroBus {
  readonly #local = new MemoryRetroBus();
  #listening: Promise<unknown> | null = null;

  constructor(private readonly sql: Sql) {}

  async publish(retroId: string, version: number) {
    await this.sql.notify(CHANNEL, JSON.stringify({ retroId, version }));
  }

  async subscribe(retroId: string, onChange: (version: number) => void) {
    // One LISTEN per process, fanned out locally. A failed LISTEN is forgotten, so the next
    // subscriber tries again instead of every stream failing until a restart.
    this.#listening ??= this.sql
      .listen(CHANNEL, (payload) => {
        try {
          const { retroId: id, version } = JSON.parse(payload) as {
            retroId: string;
            version: number;
          };
          void this.#local.publish(id, version);
        } catch {
          // Not ours; ignore.
        }
      })
      .catch((err: unknown) => {
        this.#listening = null;
        throw err;
      });
    await this.#listening;
    return this.#local.subscribe(retroId, onChange);
  }
}
