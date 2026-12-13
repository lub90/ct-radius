// Shared by the leak guards: how an error or a log can be rendered, and the check that no secret is in a text.
import { inspect } from "node:util";
import { Writable } from "node:stream";
import pino from "pino";
import { expect } from "vitest";

/** JSON.stringify that survives circular references (axios errors and live requests have them). */
export function circularSafeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === "object" && v !== null) {
      if (seen.has(v)) return "[Circular]";
      seen.add(v);
    }
    return v;
  });
}

/** A pino logger whose output is collected in memory: `text()` returns every line written so far. */
export function memoryPino(): { logger: pino.Logger; text: () => string } {
  let out = "";
  const sink = new Writable({
    write(chunk, _enc, cb) {
      out += chunk.toString();
      cb();
    }
  });
  return { logger: pino(sink), text: () => out };
}

/** The line pino writes for `logger.error({ err: e })`. */
export function loggedByPino(e: unknown): string {
  const { logger, text } = memoryPino();
  logger.error({ err: e }, "x");
  return text();
}

/** Every way an error can end up in a log: JSON, util.inspect (console.error), String, pino's serializer and line. */
export function renderings(e: unknown): Record<string, string> {
  return {
    json: circularSafeStringify(e),
    inspect: inspect(e, { depth: 10 }),
    string: String(e),
    pinoSerializer: circularSafeStringify(pino.stdSerializers.err(e as Error)),
    pinoLine: loggedByPino(e)
  };
}

/**
 * Fails if `text` holds one of the secrets, `Login <secret>`, `Bearer <secret>` or a header named Authorization.
 * Not the plain word "Login" (ordinary text).
 */
export function expectNoSecret(text: string, secrets: readonly string[], label: string): void {
  for (const secret of secrets) {
    expect(secret.length, `${label}: an empty secret checks nothing`).toBeGreaterThan(0);
    expect(text, label).not.toContain(secret);
    expect(text, label).not.toContain("Login " + secret);
    expect(text, label).not.toContain("Bearer " + secret);
  }
  expect(text.toLowerCase(), label).not.toMatch(/"?authorization"?\s*[:=]/);
}

/** expectNoSecret for every rendering of an error. */
export function expectNoSecretInError(e: unknown, secrets: readonly string[], label = "error"): void {
  for (const [name, text] of Object.entries(renderings(e))) expectNoSecret(text, secrets, `${label} (${name})`);
}
