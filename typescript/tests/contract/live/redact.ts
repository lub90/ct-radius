import { loggableError } from "../../../src/errors/loggableError.js";

/**
 * Everything the live contract run prints goes through here: the ChurchTools token, the instance host, the backend
 * URL and the usernames of contract.local.json are replaced by `<redacted>`, and so is the value of any `Login …` or `Bearer …`
 * header. Matching ignores case. Secrets shorter than 3 characters are skipped (they would shred the text and can't
 * identify anything).
 */
const PLACEHOLDER = "<redacted>";
const MIN_SECRET = 3;
const AUTH_HEADER = /\b(Login|Bearer)\s+[^\s"'`,;]+/gi;

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function redact(text: string, secrets: readonly string[]): string {
  let out = text.replace(AUTH_HEADER, (_m, scheme: string) => `${scheme} ${PLACEHOLDER}`);
  const usable = [...new Set(secrets.map((s) => s.trim()).filter((s) => s.length >= MIN_SECRET))].sort((a, b) => b.length - a.length);
  for (const secret of usable) out = out.replace(new RegExp(escapeRegExp(secret), "gi"), PLACEHOLDER);
  return out;
}

const MAX_DATA = 300;

function dataText(data: unknown): string {
  if (data === undefined) return "";
  let text: string;
  try {
    text = typeof data === "string" ? data : JSON.stringify(data);
  } catch {
    text = String(data);
  }
  return text.length > MAX_DATA ? `${text.slice(0, MAX_DATA)}…` : text;
}

function describe(e: unknown, depth: number): string {
  if (e === null || typeof e !== "object") return String(e);
  // name, message, stack and code only; a thrown non-Error object contributes its string message, nothing else
  const raw = e as { name?: unknown; message?: unknown };
  const safe =
    e instanceof Error
      ? loggableError(e)
      : Object.assign(new Error(typeof raw.message === "string" ? raw.message : "(no message)"), {
          name: typeof raw.name === "string" ? raw.name : "Error",
          stack: undefined
        });
  const parts = [`${safe.name}: ${safe.message}`];
  const code = (e as { code?: unknown }).code;
  if (typeof code === "string" || typeof code === "number") parts.push(`code ${String(code)}`);
  // axios: request method and URL only, never config.headers or request (they carry the Authorization header)
  const config = (e as { config?: { method?: unknown; url?: unknown } }).config;
  if (config && typeof config.url === "string") {
    parts.push(`request ${typeof config.method === "string" ? config.method.toUpperCase() : "?"} ${config.url}`);
  }
  // axios: status and body only, never response.headers (cookies) or response.request
  const response = (e as { response?: { status?: unknown; data?: unknown } }).response;
  if (response && typeof response === "object") {
    if (response.status !== undefined) parts.push(`status ${String(response.status)}`);
    const data = dataText(response.data);
    if (data) parts.push(`body ${data}`);
  }
  const stack = safe.stack?.split("\n").slice(1, 9).join("\n");
  let text = parts.join(", ");
  if (stack) text += `\n${stack}`;
  const cause = (e as { cause?: unknown }).cause;
  if (cause !== undefined && depth < 3) text += `\ncause: ${describe(cause, depth + 1)}`;
  return text;
}

/** A printable description of any thrown value (axios-shaped errors included), with `redact` applied. */
export function redactError(e: unknown, secrets: readonly string[]): string {
  return redact(describe(e, 0), secrets);
}

/** The secrets of this process (token, host, usernames, later the backend URL). */
const registry = new Set<string>();

export function registerSecrets(...values: (string | undefined | null)[]): void {
  for (const v of values) if (v) registry.add(v);
}

export function knownSecrets(): string[] {
  return [...registry];
}

/** Runs `fn`; anything it throws comes back as a plain Error whose message and stack are redacted. */
export async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const safe = new Error(redactError(e, knownSecrets()));
    safe.stack = safe.message;
    throw safe;
  }
}

function redactArg(a: unknown): unknown {
  if (typeof a === "string") return redact(a, knownSecrets());
  if (a instanceof Error) return redactError(a, knownSecrets());
  if (a && typeof a === "object") {
    // axios-shaped: described, never serialized (config and request hold the Authorization header)
    if ("config" in a || "request" in a || "response" in a) return redactError(a, knownSecrets());
    return redact(dataText(a), knownSecrets());
  }
  return a;
}

const METHODS = ["log", "info", "warn", "error", "debug", "trace"] as const;

/** Every console method of this process prints redacted text only. Idempotent. */
export function guardConsole(): void {
  const marker = Symbol.for("ct-radius.contract.consoleGuarded");
  const c = console as unknown as Record<string | symbol, unknown>;
  if (c[marker]) return;
  c[marker] = true;
  for (const name of METHODS) {
    const original = console[name].bind(console);
    console[name] = (...args: unknown[]) =>
      original(...args.map((a) => redactArg(a)));
  }
}
