import { open, readFile, stat, unlink } from "fs/promises";
import { randomUUID } from "crypto";

/** A lock older than this belongs to a crashed process and is taken over. */
export const STALE_LOCK_MS = 60_000;
const POLL_MS = 100;

export type RefreshLockResult<R> = { ran: true; result: R } | { ran: false; timedOut: boolean };

interface LockContent {
  pid: number;
  time: number;
  token: string;
}

/**
 * Runs `fn` while holding the lock file `lockPath` (one refresh at a time, across processes).
 * If another process holds the lock, waits until it's released or `waitMs` passed and returns
 * `ran: false` without running `fn` (`timedOut` tells which). The caller then reads what the other
 * process wrote. Staleness uses real time, not an injected clock: it must agree across processes.
 */
export async function withRefreshLock<R>(
  lockPath: string,
  waitMs: number,
  fn: () => Promise<R>
): Promise<RefreshLockResult<R>> {
  const token = randomUUID();
  if (!(await tryAcquire(lockPath, token))) {
    return { ran: false, timedOut: !(await waitForRelease(lockPath, waitMs)) };
  }
  try {
    return { ran: true, result: await fn() };
  } finally {
    await release(lockPath, token);
  }
}

/** Creates the lock file; takes over a stale one. False if someone else holds it. */
async function tryAcquire(lockPath: string, token: string): Promise<boolean> {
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
    if (!(await isStale(lockPath))) return false;
    await unlink(lockPath).catch(error => {
      if (!isCode(error, "ENOENT")) throw error;
    });
  }
  return false;
}

/** True once the lock file is gone, false if `waitMs` ran out first. */
async function waitForRelease(lockPath: string, waitMs: number): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, Math.min(POLL_MS, Math.max(0, deadline - Date.now()))));
    if (!(await exists(lockPath))) return true;
  }
  return false;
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

async function isStale(lockPath: string): Promise<boolean> {
  let time = (await readLock(lockPath))?.time;
  if (time === undefined) {
    // Unreadable content (e.g. the holder hasn't written it yet): fall back to the file's mtime.
    try {
      time = (await stat(lockPath)).mtimeMs;
    } catch (error) {
      if (isCode(error, "ENOENT")) return false;
      throw error;
    }
  }
  return Date.now() - time > STALE_LOCK_MS;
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
