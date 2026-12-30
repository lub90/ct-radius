import crypto from "crypto";
import type pino from "pino";
import { CT_GROUPS } from "./constants.js";
import { createMachineToken } from "./MachineToken.js";

export class BackendError extends Error {
  status?: number | undefined;
  problemSlug?: string | undefined;

  constructor(message: string, status?: number, problemSlug?: string) {
    super(message);
    this.name = "BackendError";
    this.status = status;
    this.problemSlug = problemSlug;
  }
}

const NOT_FOUND_SLUGS = new Set(["entry-not-found", "person-not-found"]);

/** Client for the ct-pass-store backend's GET /v1/entries/{id}. */
export class PassStoreBackendClient {
  private readonly backendUrl: string;

  constructor(
    backendUrl: string,
    private readonly clientId: string,
    private readonly key: crypto.KeyObject,
    private readonly logger: pino.Logger,
    private readonly timeoutMs: number = 3000,
  ) {
    this.backendUrl = backendUrl.replace(/\/+$/, "");
  }

  private isTimeout(e: unknown): boolean {
    const name = (e as { name?: string } | null)?.name;
    return name === "TimeoutError" || name === "AbortError";
  }

  private timeoutError(): BackendError {
    return new BackendError(`Backend ${this.backendUrl} did not answer within ${this.timeoutMs} ms`);
  }

  /**
   * Returns the trimmed encrypted secondary password, or undefined when the
   * backend reports entry-not-found / person-not-found. Everything else throws.
   */
  async getEncryptedPwd(personId: number): Promise<string | undefined> {
    if (!Number.isSafeInteger(personId) || personId <= 0) {
      throw new Error(`Invalid person id: ${personId}`);
    }

    const token = await createMachineToken(this.key, this.clientId, this.backendUrl);
    let response: Response;
    try {
      response = await fetch(`${this.backendUrl}/v1/entries/${personId}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
    } catch (e) {
      if (this.isTimeout(e)) throw this.timeoutError();
      const cause = (e as { cause?: { code?: unknown; message?: unknown } })?.cause;
      const details = [cause?.code, cause?.message].filter((x): x is string => typeof x === "string" && x !== "");
      const suffix = details.length > 0 ? ` (${details.join(": ")})` : "";
      throw new BackendError(`Backend ${this.backendUrl} is not reachable: ${(e as Error)?.message ?? "unknown error"}${suffix}`);
    }

    const contentType = response.headers.get("Content-Type") ?? "";

    if (response.status === 200) {
      if (!contentType.startsWith("application/json")) {
        throw new BackendError(`Backend ${this.backendUrl} answered 200 with unexpected content type "${contentType}"`, 200);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch (e) {
        if (this.isTimeout(e)) throw this.timeoutError();
        throw new BackendError(`Backend ${this.backendUrl} answered 200 with an invalid JSON body`, 200);
      }
      const pwd = (body as { secondaryPwd?: unknown } | null)?.secondaryPwd;
      if (typeof pwd !== "string" || pwd.trim() === "") {
        throw new BackendError(`Backend ${this.backendUrl} answered 200 without a secondaryPwd`, 200);
      }
      return pwd.trim();
    }

    if (!contentType.startsWith("application/problem+json")) {
      throw new BackendError(`Backend ${this.backendUrl} answered ${response.status} without a problem body`, response.status);
    }

    let problem: { type?: unknown; title?: unknown; detail?: unknown } | null;
    try {
      problem = await response.json();
    } catch (e) {
      if (this.isTimeout(e)) throw this.timeoutError();
      throw new BackendError(`Backend ${this.backendUrl} answered ${response.status} with an invalid problem body`, response.status);
    }

    const type = typeof problem?.type === "string" ? problem.type : undefined;
    const base = CT_GROUPS.PROBLEM_TYPE_BASES.find((b) => type?.startsWith(b));
    const slug = base === undefined ? undefined : type?.slice(base.length);

    if (response.status === 404 && slug && NOT_FOUND_SLUGS.has(slug)) {
      this.logger.info(`Backend reports ${slug} for person ${personId}`);
      return undefined;
    }

    const parts = [`Backend ${this.backendUrl} answered ${response.status}`];
    if (slug) parts.push(slug);
    else if (type !== undefined) parts.push(`unexpected problem type ${JSON.stringify(type.slice(0, 200))}`);
    if (typeof problem?.title === "string") parts.push(problem.title);
    if (typeof problem?.detail === "string") parts.push(problem.detail);
    throw new BackendError(parts.join(": "), response.status, slug);
  }
}
