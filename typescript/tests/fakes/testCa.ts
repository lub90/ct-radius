import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici";

const openssl = (cwd: string, ...args: string[]): void => {
  execFileSync("openssl", args, { cwd, stdio: "pipe" });
};

const withTempDir = <T>(fn: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), "ct-radius-testca-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

export interface TestCa {
  caPem: string;
  /** A fresh key and a certificate signed by this CA, valid for the given host names and IP addresses. */
  serverOptions(hostnames: string[]): { key: string; cert: string };
}

/** A throw-away CA (uses the `openssl` binary). The private key of the CA never leaves this function's closure. */
export function makeTestCa(): TestCa {
  const { caPem, caKeyPem } = withTempDir((dir) => {
    openssl(dir, "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "ca.key");
    openssl(
      dir,
      "req", "-x509", "-new", "-key", "ca.key", "-days", "2", "-subj", "/CN=ct-radius test CA",
      "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign", "-out", "ca.pem"
    );
    return { caPem: readFileSync(join(dir, "ca.pem"), "utf8"), caKeyPem: readFileSync(join(dir, "ca.key"), "utf8") };
  });

  return {
    caPem,
    serverOptions(hostnames) {
      return withTempDir((dir) => {
        writeFileSync(join(dir, "ca.key"), caKeyPem);
        writeFileSync(join(dir, "ca.pem"), caPem);
        const san = hostnames.map((h) => (/^[\d.]+$|:/.test(h) ? `IP:${h}` : `DNS:${h}`)).join(",");
        writeFileSync(join(dir, "ext.cnf"), `subjectAltName=${san}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`);
        openssl(dir, "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "server.key");
        openssl(dir, "req", "-new", "-key", "server.key", "-subj", "/CN=ct-radius test server", "-out", "server.csr");
        openssl(
          dir,
          "x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
          "-days", "2", "-extfile", "ext.cnf", "-out", "server.pem"
        );
        return { key: readFileSync(join(dir, "server.key"), "utf8"), cert: readFileSync(join(dir, "server.pem"), "utf8") };
      });
    }
  };
}

/**
 * Makes this process trust the CA: axios (ChurchTools client) through `https.globalAgent`, global fetch (undici)
 * through a global dispatcher. Returns a function that undoes both.
 */
export function trustTestCa(caPem: string): () => void {
  const options = https.globalAgent.options as { ca?: unknown };
  const previousCa = options.ca;
  const previousDispatcher = getGlobalDispatcher();
  options.ca = previousCa === undefined ? [caPem] : [...(Array.isArray(previousCa) ? previousCa : [previousCa]), caPem];
  setGlobalDispatcher(new Agent({ connect: { ca: caPem } }));
  return () => {
    if (previousCa === undefined) delete options.ca;
    else options.ca = previousCa;
    setGlobalDispatcher(previousDispatcher);
  };
}
