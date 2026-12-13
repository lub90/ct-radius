import { existsSync } from "fs";
import { resolve } from "path";
import type pino from "pino";

/** Where both containers share the cache files (setup/docker-compose.yml). */
export const SHARED_CACHE_DIR = "/ct-radius/cache/";

/**
 * Checks the modules' cache files for `refresh` and `health`. Throws if two modules use one file (their snapshots
 * would overwrite each other). A file outside SHARED_CACHE_DIR is an error inside the container (the directory
 * exists there): the login container would never see the refresh's snapshots, while refresh and healthcheck look
 * fine. Outside the container (local runs, tests) it is only a warning.
 */
export function checkCachePaths(
  paths: { module: string; path: string }[],
  logger: pino.Logger,
  inContainer: boolean = existsSync(SHARED_CACHE_DIR),
): void {
  const seen = new Map<string, string>();
  for (const { module, path } of paths) {
    const resolved = resolve(path);
    const other = seen.get(resolved);
    if (other !== undefined) {
      throw new Error(`${other} and ${module} use the same cache file ${resolved}; give each module its own file`);
    }
    seen.set(resolved, module);
    if (resolved.startsWith(SHARED_CACHE_DIR)) continue;
    if (inContainer) {
      throw new Error(
        `Cache file of ${module} (${path}) is not under ${SHARED_CACHE_DIR}; move it there in config.json (docs/setup.md, upgrade checklist)`
      );
    }
    logger.warn(
      `Cache file of ${module} (${path}) is not under ${SHARED_CACHE_DIR}; the login container only sees the job's snapshots on the shared volume`
    );
  }
}
