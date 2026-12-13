// The cache file's mode and owner (see restrictCacheFile): the guest snapshot holds the guest passwords.
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { restrictCacheFile } from "../../../src/core/cache/SnapshotCache.js";

const logger = () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }) as any;
const dirs: string[] = [];
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ct-radius-cachemode-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("restrictCacheFile", () => {
  it("creates a missing file with mode 600", () => {
    const p = path.join(tempDir(), "c.sqlite");
    const previous = process.umask(0o022);
    try {
      restrictCacheFile(p, logger(), 1000);
    } finally {
      process.umask(previous);
    }
    expect(fs.statSync(p).mode & 0o777).toBe(0o600);
  });

  it("tightens an existing file readable by others", () => {
    const p = path.join(tempDir(), "c.sqlite");
    fs.writeFileSync(p, "");
    fs.chmodSync(p, 0o644);
    const log = logger();
    restrictCacheFile(p, log, 1000);
    expect(fs.statSync(p).mode & 0o777).toBe(0o600);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("warns when an existing file readable by others can't be tightened (another owner)", () => {
    const p = path.join(tempDir(), "c.sqlite");
    fs.writeFileSync(p, "");
    fs.chmodSync(p, 0o644);
    vi.spyOn(fs, "chmodSync").mockImplementation(() => {
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    });
    const log = logger();
    restrictCacheFile(p, log, 1000);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0][0]).toMatch(/c\.sqlite is readable by other users and its mode can't be changed \(EPERM\)/);
  });

  it("run as root, gives a root-owned file to the owner of the cache directory, so the service user can still open it", () => {
    const dir = tempDir();
    const p = path.join(dir, "c.sqlite");
    const realStat = fs.statSync.bind(fs);
    // as if root had created it: the file reports uid/gid 0 (a test can't create a real root-owned file)
    vi.spyOn(fs, "statSync").mockImplementation(((target: fs.PathLike) =>
      target === p ? Object.assign(realStat(target), { uid: 0, gid: 0 }) : realStat(target)) as typeof fs.statSync);
    const chown = vi.spyOn(fs, "chownSync").mockImplementation(() => {});
    restrictCacheFile(p, logger(), 0);
    const { uid, gid } = realStat(dir);
    expect(chown).toHaveBeenCalledWith(p, uid, gid);
    expect(realStat(p).mode & 0o777).toBe(0o600);
  });

  it("run as root, leaves a file that already belongs to the directory's owner alone", () => {
    const p = path.join(tempDir(), "c.sqlite");
    fs.writeFileSync(p, "", { mode: 0o600 });
    const chown = vi.spyOn(fs, "chownSync");
    restrictCacheFile(p, logger(), 0);
    expect(chown).not.toHaveBeenCalled();
  });

  it("not run as root, changes no owner", () => {
    const p = path.join(tempDir(), "c.sqlite");
    const chown = vi.spyOn(fs, "chownSync");
    restrictCacheFile(p, logger(), 1000);
    expect(chown).not.toHaveBeenCalled();
  });
});
