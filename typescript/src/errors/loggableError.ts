/**
 * The error as it may be logged or printed: name, message, stack and code only. ChurchTools' client throws axios
 * errors, whose request config and request carry the API token in the Authorization header; pino and
 * console.error (util.inspect) would print them.
 */
export function loggableError(e: unknown): Error {
  const source = e instanceof Error ? e : new Error(String(e));
  const safe = new Error(source.message);
  safe.name = source.name;
  if (source.stack !== undefined) safe.stack = source.stack;
  const code = (source as { code?: unknown }).code;
  if (typeof code === "string" || typeof code === "number") Object.assign(safe, { code });
  return safe;
}
