import { CtForbiddenError, CtHttpError, CtRateLimitedError, NotAuthenticatedError, mapCtError } from "ct-utils";

/**
 * A failed ChurchTools request, named by the loader's step, the method and the path (IDs only, never a secret).
 * The original error stays reachable as `cause`, so `instanceof` checks of ct-utils' errors still work.
 */
export class CtStepError extends Error {
  readonly step: string;
  readonly method: string;
  readonly path: string;
  readonly status?: number;

  constructor(step: string, method: string, path: string, reason: string, options: { status?: number; cause?: unknown } = {}) {
    super(`${step}: ${method} ${path}: ${reason}`, "cause" in options ? { cause: options.cause } : undefined);
    this.name = "CtStepError";
    this.step = step;
    this.method = method;
    this.path = path;
    if (options.status !== undefined) this.status = options.status;
  }
}

/** The HTTP status behind an error of ct-utils' API or of a direct client call; undefined for a network error. */
function statusOf(error: unknown): number | undefined {
  if (error instanceof CtHttpError) return error.status;
  if (error instanceof CtForbiddenError) return 403;
  if (error instanceof NotAuthenticatedError) return 401;
  if (error instanceof CtRateLimitedError) return 429;
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === "number" ? status : undefined;
}

/** `ChurchTools answered <status>` plus ChurchTools' own message, or the network error's message. */
function reasonOf(error: unknown, status: number | undefined): string {
  // a raw error of a direct client call becomes ct-utils' error, which carries only ChurchTools' message
  const mapped = mapCtError(error);
  const message = mapped instanceof Error ? mapped.message : String(mapped);
  if (status === undefined) return message;
  const answered = `ChurchTools answered ${status}`;
  return message === answered ? answered : `${answered} (${message})`;
}

/** Runs one ChurchTools call; a failure is rethrown as a `CtStepError` naming step, method and path. */
export async function ctStep<T>(step: string, method: string, path: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const status = statusOf(error);
    throw new CtStepError(step, method, path, reasonOf(error, status), { ...(status !== undefined ? { status } : {}), cause: error });
  }
}
