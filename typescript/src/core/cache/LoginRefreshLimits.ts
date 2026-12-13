// Limits on a login's refresh (a login refreshes only a missing, stale or outdated snapshot): a backoff after a failure, a deadline per refresh,
// and a budget shared by all refreshes of one login process.
import type Keyv from "keyv";
import type pino from "pino";
import { loggableError } from "../../errors/loggableError.js";

const FAILED_KEY = "lastFailedAttemptAt";

/**
 * When the last refresh failed, kept in the cache file so every login process sees it. Logins
 * don't start a refresh for a while after a failure (a failing ChurchTools must not
 * cost every login a full, failing download); the refresh job ignores it.
 */
export class RefreshFailureRecord {
  constructor(
    private readonly store: Keyv,
    private readonly logger: pino.Logger
  ) {}

  /** Milliseconds since the last failure, or undefined when the last refresh succeeded. */
  async ageMs(now: number): Promise<number | undefined> {
    const at = (await this.store.get(FAILED_KEY)) as number | undefined;
    return typeof at === "number" ? now - at : undefined;
  }

  /** Best effort: a failure to write it must not hide the refresh's own error. */
  async record(now: number): Promise<void> {
    try {
      await this.store.set(FAILED_KEY, now);
    } catch (error) {
      this.logger.warn({ err: loggableError(error) }, "Could not store the time of the failed refresh");
    }
  }

  /** Best effort: the refresh before it succeeded and wrote its snapshot; a failed cleanup must not report it as failed. */
  async clear(): Promise<void> {
    try {
      await this.store.delete(FAILED_KEY);
    } catch (error) {
      this.logger.warn({ err: loggableError(error) }, "Could not clear the time of the last failed refresh");
    }
  }
}

/** Rejects with `message` if `work` hasn't settled after `ms`. A late failure of `work` is ignored. */
export async function withDeadline<R>(work: Promise<R>, ms: number, message: string): Promise<R> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  work.catch(() => {});
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One login process's time for all its refreshes together (ct-groups, then ct-guests): FreeRADIUS
 * kills the process after 10 s, so two refreshes of 6 s each must not run back to back. Real time,
 * process-wide; started by CtAuthProvider.authorize. Undefined: no budget (job, tests).
 */
let loginBudgetEndsAt: number | undefined;

export function startLoginBudget(totalMs: number | undefined): void {
  loginBudgetEndsAt = totalMs === undefined ? undefined : Date.now() + totalMs;
}

/** Milliseconds left of the login budget (may be <= 0), or undefined when none was started. */
export function loginBudgetRemainingMs(): number | undefined {
  return loginBudgetEndsAt === undefined ? undefined : loginBudgetEndsAt - Date.now();
}
