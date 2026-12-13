/** `value[key]` if `value` is a non-null object, else undefined: reads untyped JSON (ChurchTools answers, config files). */
export function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}
