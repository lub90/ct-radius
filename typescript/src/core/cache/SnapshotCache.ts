import fs from "node:fs";
import path from "node:path";
import Keyv from "keyv";
import KeyvSqlite from "@keyv/sqlite";
import type pino from "pino";
import { withRefreshLock } from "./RefreshLock.js";
import { loggableError } from "../../errors/loggableError.js";
import { RefreshFailureRecord, loginBudgetRemainingMs, withDeadline } from "./LoginRefreshLimits.js";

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
  lockWaitMs?: number; // a login's wait for another refresh, default 5000
  jobLockWaitMs?: number; // the refresh job's wait for another refresh, default 120000
  loginDeadlineMs?: number; // a login's refresh must finish within this, default 6000
  failureBackoffMs?: number; // no login refresh for this long after a failed one, default 300000
  /** False: the snapshot was built for another config and counts as stale. */
  isCurrent?: (snapshot: Snapshot<T>) => boolean;
  skipRefreshOnMiss?: (name: string, snapshot: Snapshot<T> | undefined) => boolean;
  now?: () => number; // default Date.now
}

const SNAPSHOT_KEY = "snapshot";
const UNKNOWN_PREFIX = "unknown:";
const BUSY_TIMEOUT_MS = 5000;

/** How a locked refresh ended: this process loaded, another one held the lock, or the wait ran out. */
type RefreshOutcome = "loaded" | "other" | "timedOut";

/** A login's refresh attempt: a current snapshot, or why there is none ("busy": another one still runs). */
type LoginRefresh<T> =
  | { ok: true; snapshot: Snapshot<T> }
  | { ok: false; reason: "failed" | "backoff" | "busy"; error: Error };

const normalize = (name: string): string => name.trim().toLowerCase();

/**
 * Keeps the cache file readable and writable by its owner only: ct-guests' snapshot holds the guest passwords. A missing
 * file is created with mode 600; an existing one readable by others is tightened, and if that fails (the file belongs
 * to another user) a warning is logged. SQLite gives its journal the database file's mode. The login processes and the
 * refresh job run as the same user (uid 65998, setup/docker-compose.yml), so owner-only is enough. Run as root (e.g. a
 * manual `docker exec` without `-u`), the file is handed to the owner of the cache directory, so that a root-owned 600
 * file can't lock the service user out. Any other failure is left to SQLite to report when it opens the file.
 */
export function restrictCacheFile(cachePath: string, logger: pino.Logger, uid: number | undefined = process.getuid?.()): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(cachePath);
  } catch (e) {
    if ((e as { code?: unknown })?.code !== "ENOENT") return;
    try {
      fs.closeSync(fs.openSync(cachePath, "a", 0o600));
      stat = fs.statSync(cachePath);
    } catch {
      return;
    }
  }
  if (uid === 0) {
    try {
      const dir = fs.statSync(path.dirname(cachePath));
      if (stat.uid !== dir.uid || stat.gid !== dir.gid) fs.chownSync(cachePath, dir.uid, dir.gid);
    } catch (e) {
      const code = (e as { code?: unknown })?.code;
      logger.warn(`Cache file ${cachePath} can't be given to the cache directory's owner${typeof code === "string" ? ` (${code})` : ""}`);
    }
  }
  const mode = stat.mode & 0o777;
  if ((mode & 0o077) === 0) return;
  try {
    fs.chmodSync(cachePath, mode & 0o700);
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    logger.warn(`Cache file ${cachePath} is readable by other users and its mode can't be changed${typeof code === "string" ? ` (${code})` : ""}`);
  }
}

const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));


/**
 * A whole-list cache in one SQLite file, shared by the login processes and the refresh job
 * (design 5.2-5.3). The snapshot is one key, so a refresh replaces it in a single write and only
 * after `load` succeeded. Names that aren't in it are marked unknown for `unknownTtlMs`.
 * Logins bound their refresh (deadline, backoff after a failure); the job waits longer and must
 * end with a newer snapshot or reject.
 */
export class SnapshotCache<T> {
  private readonly store: Keyv;
  private readonly failures: RefreshFailureRecord;
  private readonly cachePath: string;
  private readonly lockPath: string;
  private readonly load: () => Promise<SnapshotLoad<T>>;
  private readonly unknownTtlMs: number;
  private readonly maxAgeMs: number;
  private readonly logger: pino.Logger;
  private readonly lockWaitMs: number;
  private readonly jobLockWaitMs: number;
  private readonly loginDeadlineMs: number;
  private readonly failureBackoffMs: number;
  private readonly isCurrent: ((snapshot: Snapshot<T>) => boolean) | undefined;
  private readonly skipRefreshOnMiss: ((name: string, snapshot: Snapshot<T> | undefined) => boolean) | undefined;
  private readonly now: () => number;

  constructor(opts: SnapshotCacheOptions<T>) {
    restrictCacheFile(opts.cachePath, opts.logger);
    this.store = new Keyv({
      store: new KeyvSqlite({ uri: "sqlite://" + opts.cachePath, busyTimeout: BUSY_TIMEOUT_MS }),
      throwOnErrors: true // errors reject the call instead of going to an "error" event
    });
    this.failures = new RefreshFailureRecord(this.store, opts.logger);
    this.cachePath = opts.cachePath;
    this.lockPath = `${opts.cachePath}.lock`;
    this.load = opts.load;
    this.unknownTtlMs = opts.unknownTtlMs;
    this.maxAgeMs = opts.maxAgeMs;
    this.logger = opts.logger;
    this.lockWaitMs = opts.lockWaitMs ?? 5000;
    this.jobLockWaitMs = opts.jobLockWaitMs ?? 120_000;
    this.loginDeadlineMs = opts.loginDeadlineMs ?? 6000;
    this.failureBackoffMs = opts.failureBackoffMs ?? 300_000;
    this.isCurrent = opts.isCurrent;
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

    if (!snapshot || this.isStale(snapshot)) {
      refreshTried = true;
      const result = await this.loginRefresh(snapshot);
      if (result.ok) {
        snapshot = result.snapshot;
        current = true;
      } else if (!snapshot) {
        throw result.error;
      } else if (result.reason === "busy") {
        this.logger.warn(`${result.error.message}; using the existing snapshot`);
      } else {
        this.logStaleUse(snapshot, result.error);
      }
    }

    if (Object.hasOwn(snapshot.entries, name)) return snapshot.entries[name];
    if (await this.hasUnknownMark(name)) return undefined;
    if (this.skipRefreshOnMiss?.(name, snapshot)) return undefined;

    if (!refreshTried) {
      const result = await this.loginRefresh(snapshot);
      if (!result.ok) {
        // No current list, so don't mark the name.
        if (result.reason === "failed") {
          this.logger.error({ err: loggableError(result.error) }, `Refresh for unknown name "${name}" failed`);
        } else {
          this.logger.info(`No refresh for unknown name "${name}": ${result.error.message}`);
        }
        return undefined;
      }
      snapshot = result.snapshot;
      current = true;
      if (Object.hasOwn(snapshot.entries, name)) return snapshot.entries[name];
    }

    // Only mark when the miss is based on a current list (not an old one kept during an outage).
    if (current) {
      await this.store.set(UNKNOWN_PREFIX + name, this.now() + this.unknownTtlMs, this.unknownTtlMs);
    }
    return undefined;
  }

  /**
   * The refresh job: loads and replaces the snapshot, ignoring the login backoff. If another
   * process held the lock, its newer snapshot counts; if it ended without one, this one loads.
   * Rejects when it neither wrote nor saw a newer snapshot (the old one stays).
   */
  async refresh(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = await this.readSnapshot();
      const outcome = await this.refreshUnderLock(this.jobLockWaitMs);
      if (outcome === "loaded") return;
      if (outcome === "timedOut") {
        throw new Error(
          `Another refresh of ${this.cachePath} is still running after ${this.jobLockWaitMs / 1000} s; no newer snapshot`
        );
      }
      if (this.isNewer(await this.readSnapshot(), before)) {
        this.logger.info(`Another process refreshed ${this.cachePath} meanwhile`);
        return;
      }
    }
    throw new Error(`Refreshes of ${this.cachePath} by other processes kept ending without a newer snapshot`);
  }

  async readSnapshot(): Promise<Snapshot<T> | undefined> {
    return (await this.store.get(SNAPSHOT_KEY)) as Snapshot<T> | undefined;
  }

  /** Closes the SQLite connection. */
  async close(): Promise<void> {
    await this.store.disconnect();
  }

  private isStale(snapshot: Snapshot<T>): boolean {
    return this.now() - snapshot.createdAt > this.maxAgeMs || (this.isCurrent !== undefined && !this.isCurrent(snapshot));
  }

  private isNewer(after: Snapshot<T> | undefined, before: Snapshot<T> | undefined): after is Snapshot<T> {
    return after !== undefined && after.createdAt !== before?.createdAt;
  }

  /** A login's bounded refresh: skipped during the backoff, limited by the deadline and the lock wait. */
  private async loginRefresh(before: Snapshot<T> | undefined): Promise<LoginRefresh<T>> {
    const sinceFailure = await this.failures.ageMs(this.now());
    if (sinceFailure !== undefined && sinceFailure >= 0 && sinceFailure < this.failureBackoffMs) {
      const seconds = Math.floor(sinceFailure / 1000);
      const error = new Error(
        `The last refresh of ${this.cachePath} failed ${seconds} s ago; logins retry after ${this.failureBackoffMs / 1000} s`
      );
      return { ok: false, reason: "backoff", error };
    }
    const budget = loginBudgetRemainingMs();
    if (budget !== undefined && budget <= 0) {
      const error = new Error(`No time left in this login for a refresh of ${this.cachePath}`);
      return { ok: false, reason: "busy", error };
    }
    const limit = (ms: number) => (budget === undefined ? ms : Math.min(ms, budget));
    try {
      const outcome = await this.refreshUnderLock(limit(this.lockWaitMs), limit(this.loginDeadlineMs));
      if (outcome === "timedOut") {
        const error = new Error(`Another refresh of ${this.cachePath} is still running after ${limit(this.lockWaitMs)} ms`);
        return { ok: false, reason: "busy", error };
      }
      const after = await this.readSnapshot();
      if (outcome === "loaded" ? after !== undefined : this.isNewer(after, before)) {
        return { ok: true, snapshot: after! };
      }
      const error = new Error(`Another process's refresh of ${this.cachePath} ended without a newer snapshot`);
      return { ok: false, reason: "failed", error };
    } catch (error) {
      return { ok: false, reason: "failed", error: asError(error) };
    }
  }

  private async refreshUnderLock(waitMs: number, deadlineMs?: number): Promise<RefreshOutcome> {
    const outcome = await withRefreshLock(this.lockPath, waitMs, async () => {
      let names: string[];
      try {
        const loaded =
          deadlineMs === undefined
            ? await this.load()
            : await withDeadline(this.load(), deadlineMs, `Refresh of ${this.cachePath} took longer than ${deadlineMs} ms`);
        const entries: Record<string, T> = {};
        for (const [key, value] of Object.entries(loaded.entries)) {
          entries[normalize(key)] = value;
        }
        const snapshot: Snapshot<T> = { createdAt: this.now(), entries, meta: loaded.meta ?? {} };
        await this.store.set(SNAPSHOT_KEY, snapshot);
        names = Object.keys(entries);
      } catch (error) {
        await this.failures.record(this.now());
        throw error;
      }
      await this.failures.clear();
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
      { err: loggableError(error), snapshotAgeMinutes: minutes },
      `Refresh failed; using the old snapshot from ${minutes} minutes ago`
    );
  }
}
