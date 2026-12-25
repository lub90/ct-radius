import type { z } from "zod";

/**
 * One line per problem of a config check: `- <path>: <message>`. An unknown key (the schemas are strict, issue #10)
 * gets its own line per key with its full path, so a typo such as `vlanMaping` is named where it is.
 */
/** Keys that were accepted with a warning up to v1.1.0 and are refused since (#18); the message says to delete them. */
const REMOVED_KEYS = new Set(["cacheTimeout", "unknownNameSeconds"]);

export function formatConfigIssues(issues: readonly z.core.$ZodIssue[]): string {
  const lines: string[] = [];
  for (const issue of issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        const where = [...issue.path, key].join(".");
        lines.push(REMOVED_KEYS.has(key)
          ? `- ${where}: removed after v1.1.0 (no longer used); delete it from config.json`
          : `- ${where}: unknown key (check its spelling against setup/config-reference.jsonc)`);
      }
    } else {
      lines.push(`- ${issue.path.join(".")}: ${issue.message}`);
    }
  }
  return lines.join("\n");
}
