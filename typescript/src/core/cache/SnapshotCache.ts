import Keyv from "keyv";
import KeyvSqlite from "@keyv/sqlite";
import type pino from "pino";
import { withRefreshLock } from "./RefreshLock.js";

export interface Snapshot<T> {
  createdAt: number;
  entries: Record<string, T>;
  meta: Record<string, unknown>;
}

export interface SnapshotLoad<T> {
  entries: Record<string, T>;
  meta?: Record<string, unknown>;
}

export interface SnapshotCacheOptions<T> {
  cachePath: string; // *.sqlite
  load: () => Promise<SnapshotLoad<T>>; // throws on any failure
  unknownTtlMs: number;
  maxAgeMs: number;
  logger: pino.Logger;
  lockWaitMs?: number; // default 5000
  skipRefreshOnMiss?: (name: string, snapshot: Snapshot<T> | undefined) => boolean;
  now?: () => number; // default Date.now
}

const SNAPSHOT_KEY = "snapshot";
const UNKNOWN_PREFIX = "unknown:";
const BUSY_TIMEOUT_MS = 5000;

/** How a locked refresh ended: this process loaded, another one did, or the wait for it ran out. */
type RefreshOutcome = "loaded" | "other" | "timedOut";

const normalize = (name: string): string => name.trim().toLowerCase();

/**
 * A whole-list cache in one SQLite file, shared by the login processes and the refresh job
 * (design 5.2-5.3). The snapshot is one key, so a refresh replaces it in a single write and only
 * after `load` succeeded. Names that aren't in it are marked unknown for `unknownTtlMs`.
 */
export class SnapshotCache<T> {
  private readonly store: Keyv;
  private readonly cachePath: string;
  private readonly lockPath: string;
  private readonly load: () => Promise<SnapshotLoad<T>>;
  private readonly unknownTtlMs: number;
  private readonly maxAgeMs: number;
  private readonly logger: pino.Logger;
  private readonly lockWaitMs: number;
  private readonly skipRefreshOnMiss: ((name: string, snapshot: Snapshot<T> | undefined) => boolean) | undefined;
  private readonly now: () => number;

  constructor(opts: SnapshotCacheOptions<T>) {
    this.store = new Keyv({
      store: new KeyvSqlite({ uri: "sqlite://" + opts.cachePath, busyTimeout: BUSY_TIMEOUT_MS }),
      throwOnErrors: true // errors reject the call instead of going to an "error" event
    });
    this.cachePath = opts.cachePath;
    this.lockPath = `${opts.cachePath}.lock`;
    this.load = opts.load;
    this.unknownTtlMs = opts.unknownTtlMs;
    this.maxAgeMs = opts.maxAgeMs;
    this.logger = opts.logger;
    this.lockWaitMs = opts.lockWaitMs ?? 5000;
    this.skipRefreshOnMiss = opts.skipRefreshOnMiss;
    this.now = opts.now ?? Date.now;
  }

  /** The login path (design 5.2). Resolves `undefined` for "not found". */
  async lookup(rawName: string): Promise<T | undefined> {
    const name = normalize(rawName);
    let snapshot = await this.readSnapshot();
    // Whether this call already tried a refresh, and whether that gave a current list.
    let refreshTried = false;
    let current = false;

    if (!snapshot || this.now() - snapshot.createdAt > this.maxAgeMs) {
      refreshTried = true;
      try {
        current = (await this.refreshUnderLock()) !== "timedOut";
        snapshot = (await this.readSnapshot()) ?? snapshot;
      } catch (error) {
        if (!snapshot) throw error;
        this.logStaleUse(snapshot, error);
      }
      if (!snapshot) throw new Error(`No snapshot in ${this.cachePath} after waiting for another process's refresh`);
      if (!current) this.logger.warn(`Another refresh of ${this.cachePath} is still running; using the existing snapshot`);
    }

    if (Object.hasOwn(snapshot.entries, name)) return snapshot.entries[name];
    if (await this.hasUnknownMark(name)) return undefined;
    if (this.skipRefreshOnMiss?.(name, snapshot)) return undefined;

    if (!refreshTried) {
      try {
        current = (await this.refreshUnderLock()) !== "timedOut";
      } catch (error) {
        this.logger.error({ err: error }, `Refresh for unknown name "${name}" failed`);
        return undefined;
      }
      if (!current) return undefined; // the wait for another refresh ran out: don't mark
      snapshot = (await this.readSnapshot()) ?? snapshot;
      if (Object.hasOwn(snapshot.entries, name)) return snapshot.entries[name];
    }

    // Only mark when the miss is based on a current list (not an old one kept during an outage).
    if (current) {
      await this.store.set(UNKNOWN_PREFIX + name, this.now() + this.unknownTtlMs, this.unknownTtlMs);
    }
    return undefined;
  }

  /** Loads and replaces the snapshot. Throws if `load` fails (the old snapshot stays). */
  async refresh(): Promise<void> {
    if ((await this.refreshUnderLock()) === "timedOut") {
      this.logger.warn(`Another refresh of ${this.cachePath} is still running; skipped this one`);
    }
  }

  async readSnapshot(): Promise<Snapshot<T> | undefined> {
    return (await this.store.get(SNAPSHOT_KEY)) as Snapshot<T> | undefined;
  }

  /** Closes the SQLite connection. */
  async close(): Promise<void> {
    await this.store.disconnect();
  }

  private async refreshUnderLock(): Promise<RefreshOutcome> {
    const outcome = await withRefreshLock(this.lockPath, this.lockWaitMs, async () => {
      const loaded = await this.load();
      const entries: Record<string, T> = {};
      for (const [key, value] of Object.entries(loaded.entries)) {
        entries[normalize(key)] = value;
      }
      const snapshot: Snapshot<T> = { createdAt: this.now(), entries, meta: loaded.meta ?? {} };
      await this.store.set(SNAPSHOT_KEY, snapshot);
      const names = Object.keys(entries);
      if (names.length > 0) {
        await this.store.delete(names.map(n => UNKNOWN_PREFIX + n));
      }
    });
    if (outcome.ran) return "loaded";
    return outcome.timedOut ? "timedOut" : "other";
  }

  private async hasUnknownMark(name: string): Promise<boolean> {
    const expiry = (await this.store.get(UNKNOWN_PREFIX + name)) as number | undefined;
    return typeof expiry === "number" && this.now() < expiry;
  }

  private logStaleUse(snapshot: Snapshot<T>, error: unknown): void {
    const minutes = Math.floor((this.now() - snapshot.createdAt) / 60_000);
    this.logger.error(
      { err: error, snapshotAgeMinutes: minutes },
      `Refresh failed; using the old snapshot from ${minutes} minutes ago`
    );
  }
}
