import { open, readFile, stat, unlink, utimes } from "fs/promises";
import { readFileSync, unlinkSync } from "fs";
import { randomUUID } from "crypto";

/** A lock whose file wasn't touched for this long belongs to a killed process and is taken over. */
export const STALE_LOCK_MS = 10_000;
/** How often the holder touches the lock file's mtime while it runs. */
export const HEARTBEAT_MS = 2_000;
const POLL_MS = 100;

/** Overridable for tests. */
export interface RefreshLockTiming {
  heartbeatMs?: number;
  staleMs?: number;
}

/** Locks this process holds right now (path -> token), so a signal handler can release them. */
const heldLocks = new Map<string, string>();

export type RefreshLockResult<R> = { ran: true; result: R } | { ran: false; timedOut: boolean };

interface LockContent {
  pid: number;
  time: number;
  token: string;
}

/**
 * Runs `fn` while holding the lock file `lockPath` (one refresh at a time, across processes).
 * While `fn` runs, the holder touches the file's mtime every `heartbeatMs`; a lock not touched
 * for `staleMs` belongs to a killed process. If another process holds the lock, waits until it's
 * released (or went stale) or `waitMs` passed and returns `ran: false` without running `fn`
 * (`timedOut` tells which). The caller then reads what the other process wrote. Staleness uses
 * real time and file mtimes, not an injected clock: it must agree across processes.
 */
export async function withRefreshLock<R>(
  lockPath: string,
  waitMs: number,
  fn: () => Promise<R>,
  timing: RefreshLockTiming = {}
): Promise<RefreshLockResult<R>> {
  const staleMs = timing.staleMs ?? STALE_LOCK_MS;
  const token = randomUUID();
  if (!(await tryAcquire(lockPath, token, staleMs))) {
    return { ran: false, timedOut: !(await waitForRelease(lockPath, waitMs, staleMs)) };
  }
  heldLocks.set(lockPath, token);
  const heartbeat = setInterval(() => void touch(lockPath, token), timing.heartbeatMs ?? HEARTBEAT_MS);
  heartbeat.unref();
  try {
    return { ran: true, result: await fn() };
  } finally {
    clearInterval(heartbeat);
    heldLocks.delete(lockPath);
    await release(lockPath, token);
  }
}

/**
 * Removes every lock this process holds, synchronously (for a SIGTERM/SIGINT handler: `finally`
 * blocks don't run when the process is killed). Best effort; never throws.
 */
export function releaseHeldLocksSync(): void {
  for (const [lockPath, token] of heldLocks) {
    try {
      const content = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<LockContent>;
      if (content.token === token) unlinkSync(lockPath);
    } catch {
      // gone, or not ours to remove
    }
  }
  heldLocks.clear();
}

let signalHandlersInstalled = false;

/** On SIGTERM/SIGINT: release held locks, then exit with 128 + signal number. Installs once. */
export function installLockReleaseOnSignals(): void {
  if (signalHandlersInstalled) return;
  signalHandlersInstalled = true;
  const handler = (code: number) => () => {
    releaseHeldLocksSync();
    process.exit(code);
  };
  process.once("SIGTERM", handler(143));
  process.once("SIGINT", handler(130));
}

/** Creates the lock file; takes over a stale one. False if someone else holds it. */
async function tryAcquire(lockPath: string, token: string, staleMs: number): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(lockPath, "wx");
      try {
        const content: LockContent = { pid: process.pid, time: Date.now(), token };
        await handle.writeFile(JSON.stringify(content));
      } finally {
        await handle.close();
      }
      return true;
    } catch (error) {
      if (!isCode(error, "EEXIST")) throw error;
    }
    if (!(await isStale(lockPath, staleMs))) return false;
    await unlink(lockPath).catch(error => {
      if (!isCode(error, "ENOENT")) throw error;
    });
  }
  return false;
}

/** True once the lock file is gone or went stale (holder killed), false if `waitMs` ran out first. */
async function waitForRelease(lockPath: string, waitMs: number, staleMs: number): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, Math.min(POLL_MS, Math.max(0, deadline - Date.now()))));
    if (!(await exists(lockPath)) || (await isStale(lockPath, staleMs))) return true;
  }
  return false;
}

/** The heartbeat: refreshes the lock file's mtime if the lock is still ours. Never throws. */
async function touch(lockPath: string, token: string): Promise<void> {
  try {
    if ((await readLock(lockPath))?.token !== token) return;
    const now = new Date();
    await utimes(lockPath, now, now);
  } catch {
    // a missed beat only matters if many in a row are missed
  }
}

/** Removes the lock only if it's still ours (a slow holder must not delete a takeover's lock). */
async function release(lockPath: string, token: string): Promise<void> {
  const content = await readLock(lockPath);
  if (content?.token === token) {
    await unlink(lockPath).catch(error => {
      if (!isCode(error, "ENOENT")) throw error;
    });
  }
}

async function isStale(lockPath: string, staleMs: number): Promise<boolean> {
  try {
    return Date.now() - (await stat(lockPath)).mtimeMs > staleMs;
  } catch (error) {
    if (isCode(error, "ENOENT")) return false;
    throw error;
  }
}

async function readLock(lockPath: string): Promise<Partial<LockContent> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(lockPath, "utf8"));
    if (parsed && typeof parsed === "object" && typeof (parsed as LockContent).time === "number") {
      return parsed as Partial<LockContent>;
    }
  } catch {
    // missing or not (yet) valid JSON
  }
  return undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isCode(error, "ENOENT")) return false;
    throw error;
  }
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === code;
}
