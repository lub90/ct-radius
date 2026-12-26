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

/** What is stored, for the health command: no snapshot, one made for another config, one dated in the
 * future (the clock was wrong), or one of this config. */
export type SnapshotStatus =
  | { state: "missing" }
  | { state: "otherConfig"; ageMs: number }
  | { state: "future" }
  | { state: "present"; ageMs: number };

/** A list dated further in the future than this has no usable age: the clock was wrong when it was written, or is now. */
const CLOCK_TOLERANCE_MS = 300_000;

export interface SnapshotLoad<T> {
  entries: Record<string, T>;
  meta?: Record<string, unknown>;
}

export interface SnapshotCacheOptions<T> {
  cachePath: string; // *.sqlite
  load: () => Promise<SnapshotLoad<T>>; // throws on any failure
  maxAgeMs: number;
  /** A login that can't refresh a snapshot older than this throws instead of using it. Default: no limit. */
  rejectAfterMs?: number;
  /**
   * Asked after a failed load: the entries of the old snapshot to keep (it keeps its createdAt), or undefined for all.
   */
  keepAfterFailure?: (error: unknown, old: Snapshot<T>) => Record<string, T> | undefined;
  logger: pino.Logger;
  lockWaitMs?: number; // a login's wait for another refresh, default 5000
  jobLockWaitMs?: number; // the refresh job's wait for another refresh, default 120000
  loginDeadlineMs?: number; // a login's refresh must finish within this, default 6000
  failureBackoffMs?: number; // no login refresh for this long after a failed one, default 300000
  /** False: the snapshot was built for another config and counts as stale. */
  isCurrent?: (snapshot: Snapshot<T>) => boolean;
  now?: () => number; // default Date.now
}

const SNAPSHOT_KEY = "snapshot";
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
 * (docs/ct-groups.md, "How the data is loaded"). The snapshot is one key, so a refresh replaces it in a single write and only
 * after `load` succeeded. A name that isn't in it is not found: a login never refreshes for an unknown name (anyone in
 * reach of the WiFi can send any name, and each would cost a full load of ChurchTools). New names arrive with the
 * refresh job, which can also be started by hand.
 * Logins bound their refresh (deadline, backoff after a failure); the job waits longer and must
 * end with a newer snapshot or reject.
 */
export class SnapshotCache<T> {
  private readonly store: Keyv;
  private readonly failures: RefreshFailureRecord;
  private readonly cachePath: string;
  private readonly lockPath: string;
  private readonly load: () => Promise<SnapshotLoad<T>>;
  private readonly maxAgeMs: number;
  private readonly rejectAfterMs: number;
  private readonly keepAfterFailure: SnapshotCacheOptions<T>["keepAfterFailure"];
  private readonly logger: pino.Logger;
  private readonly lockWaitMs: number;
  private readonly jobLockWaitMs: number;
  private readonly loginDeadlineMs: number;
  private readonly failureBackoffMs: number;
  private readonly isCurrent: ((snapshot: Snapshot<T>) => boolean) | undefined;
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
    this.maxAgeMs = opts.maxAgeMs;
    this.rejectAfterMs = opts.rejectAfterMs ?? Infinity;
    this.keepAfterFailure = opts.keepAfterFailure;
    this.logger = opts.logger;
    this.lockWaitMs = opts.lockWaitMs ?? 5000;
    this.jobLockWaitMs = opts.jobLockWaitMs ?? 120_000;
    this.loginDeadlineMs = opts.loginDeadlineMs ?? 6000;
    this.failureBackoffMs = opts.failureBackoffMs ?? 300_000;
    this.isCurrent = opts.isCurrent;
    this.now = opts.now ?? Date.now;
  }

  /**
   * The login path. Resolves `undefined` for "not found". Refreshes only when there is no snapshot or it
   * is stale (too old, or built for another config), never because a name is missing. Throws when a snapshot older
   * than `rejectAfterMs`, or dated in the future, can't be refreshed.
   */
  async lookup(rawName: string): Promise<T | undefined> {
    const name = normalize(rawName);
    let snapshot = await this.readSnapshot();

    if (!snapshot || this.isStale(snapshot)) {
      const result = await this.loginRefresh(snapshot);
      if (result.ok) {
        snapshot = result.snapshot;
      } else if (!snapshot) {
        throw result.error;
      } else {
        // The failed refresh may have shortened it, or another process replaced it meanwhile.
        snapshot = (await this.readSnapshot()) ?? snapshot;
        this.refuseTooOld(snapshot, result.error);
        if (result.reason === "busy") this.logger.warn(`${result.error.message}; using the existing snapshot`);
        else this.logStaleUse(snapshot, result.error);
      }
    }

    return Object.hasOwn(snapshot.entries, name) ? snapshot.entries[name] : undefined;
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

  /** The stored snapshot's state and age (slightly in the future counts as 0). Never loads or locks; like every
   * SnapshotCache it opens the cache file, creating an empty one (mode 600) if it is missing. */
  async status(): Promise<SnapshotStatus> {
    const snapshot = await this.readSnapshot();
    if (!snapshot) return { state: "missing" };
    if (this.isFuture(snapshot)) return { state: "future" };
    const ageMs = Math.max(0, this.now() - snapshot.createdAt);
    if (this.isCurrent !== undefined && !this.isCurrent(snapshot)) return { state: "otherConfig", ageMs };
    return { state: "present", ageMs };
  }

  async readSnapshot(): Promise<Snapshot<T> | undefined> {
    return (await this.store.get(SNAPSHOT_KEY)) as Snapshot<T> | undefined;
  }

  /** Closes the SQLite connection. */
  async close(): Promise<void> {
    await this.store.disconnect();
  }

  private isStale(snapshot: Snapshot<T>): boolean {
    return this.isFuture(snapshot) || this.now() - snapshot.createdAt > this.maxAgeMs || (this.isCurrent !== undefined && !this.isCurrent(snapshot));
  }

  /** Dated in the future, or without a usable date. */
  private isFuture(snapshot: Snapshot<T>): boolean {
    return !(this.now() - snapshot.createdAt >= -CLOCK_TOLERANCE_MS);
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
      } catch (error) {
        await this.failures.record(this.now());
        await this.shortenAfterFailure(error);
        throw error;
      }
      await this.failures.clear();
    });
    if (outcome.ran) return "loaded";
    return outcome.timedOut ? "timedOut" : "other";
  }

  /** Best effort under the refresh lock: drops what `keepAfterFailure` doesn't keep; the refresh's own error counts. */
  private async shortenAfterFailure(error: unknown): Promise<void> {
    if (this.keepAfterFailure === undefined) return;
    try {
      const old = await this.readSnapshot();
      const entries = old && this.keepAfterFailure(error, old);
      if (!entries) return;
      const removed = Object.keys(old.entries).length - Object.keys(entries).length;
      if (removed === 0) return;
      await this.store.set(SNAPSHOT_KEY, { ...old, entries });
      this.logger.warn(`Refresh of ${this.cachePath} failed; removed ${removed} entries that no longer exist from the old list`);
    } catch (e) {
      this.logger.warn({ err: loggableError(e) }, `Could not shorten the old list in ${this.cachePath}`);
    }
  }

  private refuseTooOld(snapshot: Snapshot<T>, cause: Error): void {
    if (this.isFuture(snapshot)) {
      throw new Error(
        `The list in ${this.cachePath} is dated in the future (wrong clock?) and can't be refreshed: ${cause.message}`
      );
    }
    const ageMs = this.now() - snapshot.createdAt;
    if (ageMs <= this.rejectAfterMs) return;
    const hours = (ms: number) => `${Math.round((ms / 3_600_000) * 10) / 10} h`;
    throw new Error(
      `The list in ${this.cachePath} is ${hours(ageMs)} old, more than the allowed ${hours(this.rejectAfterMs)} ` +
        `(rejectAfterSnapshotAgeSeconds), and can't be refreshed: ${cause.message}`
    );
  }

  private logStaleUse(snapshot: Snapshot<T>, error: unknown): void {
    const minutes = Math.floor((this.now() - snapshot.createdAt) / 60_000);
    this.logger.error(
      { err: loggableError(error), snapshotAgeMinutes: minutes },
      `Refresh failed; using the old snapshot from ${minutes} minutes ago`
    );
  }
}
