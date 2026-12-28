/**
 * Local stand-ins for ChurchTools and the ct-pass-store backend, for the FreeRADIUS end-to-end run
 * (freeradius-configs/tests/run-eap-tests.sh --real). From typescript/:
 *
 *     npx tsx tests/e2e/fakeServices.ts --dir <dir>
 *
 * Writes into <dir>: config.json and .env for ct-radius, ca.pem (the fakes' CA), both keys (encrypted),
 * sentinels.json (every secret value of this run, fresh each time, plus the NT hash of each password),
 * seed.json (the seeded users) and, last, control.url. Runs until SIGTERM. Control endpoints (plain http):
 *   POST /set-password {"personId":n,"password":s}   new backend entry for the person
 *   POST /machine-client {"id":s,"publicKey":s}      register (or replace) a machine client with the public key
 *                                                    as `keygen` prints it (base64url); permission entries:read
 *   POST /down {"service":"ct"|"backend","down":bool}
 *   GET  /calls  -> {"ct":{"/persons":n,...},"backend":n}
 *   POST /reset-calls
 * Every name and value is invented; nothing here talks to a real service.
 */
import crypto from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateMachineKey } from "../../src/keygen.js";
import { FakeBackend } from "../fakes/FakeBackend.js";
import { FakeChurchTools } from "../fakes/FakeChurchTools.js";
import { makeTestCa } from "../fakes/testCa.js";

const MACHINE_CLIENT_ID = "ct-radius";
const GUEST_PREFIX = "wlan-";
const ACCESS_GROUP = 10;
const VLAN_GROUP = 20;
const MEMBER_VLAN = 42;
const GUEST_VLAN = 40;
const GUEST_VLAN_NOT_ALLOWED = 99;
const EXTENSION_MODULE_ID = 7;
/** Short, so the run can make the snapshot stale by waiting (the ChurchTools-down scenario). */
export const SNAPSHOT_MAX_AGE_SECONDS = 10;

/** Valid guests whose names run-eap-tests.sh logs in with, to compare FreeRADIUS with `usernameProblem`. */
const PROBE_NAMES = [
  "jörg", "JÖRG2", "a.b", "o'neil", "a%b", "a$b", "a@b.de", "a@b.c.de",
  "a b", "a#b", "a#40", 'a"b', "a\\b", "a..b", "ab.", "a@b", "a@.b.de", "a@b@c.de", "a@b.de.",
  "a\u00a0b", "a\u200bb", "a\u0001b", "a\u0085b", "a\tb", "a\u007fb"
].map((n) => `wlan-${n}`);

const DAY_MS = 24 * 60 * 60 * 1000;

/** A distinct random value per name and run; only characters ct-radius accepts in passwords. */
const sentinel = (name: string): string => `Snt${name.replace(/[^A-Za-z0-9]/g, "")}-${crypto.randomBytes(12).toString("hex")}`;

/** The NT hash (MD4 of the UTF-16LE password) as FreeRADIUS computes it for MSCHAPv2, lower-case hex. */
export function ntHash(password: string): string {
  return md4(Buffer.from(password, "utf16le")).toString("hex");
}

/** RFC 1320. OpenSSL 3 (and so node:crypto) dropped MD4 from its default provider. */
function md4(message: Buffer): Buffer {
  const bitLength = message.length * 8;
  const padded = Buffer.alloc((((message.length + 8) >> 6) + 1) * 64);
  message.copy(padded);
  padded[message.length] = 0x80;
  padded.writeUInt32LE(bitLength >>> 0, padded.length - 8);
  padded.writeUInt32LE(Math.floor(bitLength / 2 ** 32), padded.length - 4);

  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  const F = (x: number, y: number, z: number) => (x & y) | (~x & z);
  const G = (x: number, y: number, z: number) => (x & y) | (x & z) | (y & z);
  const H = (x: number, y: number, z: number) => x ^ y ^ z;
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
  const X = new Array<number>(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) X[i] = padded.readUInt32LE(off + i * 4);
    const [aa, bb, cc, dd] = [a, b, c, d];
    const r1 = (p: number, q: number, r: number, s: number, k: number, sh: number) => rotl((p + F(q, r, s) + X[k]!) | 0, sh);
    const r2 = (p: number, q: number, r: number, s: number, k: number, sh: number) => rotl((p + G(q, r, s) + X[k]! + 0x5a827999) | 0, sh);
    const r3 = (p: number, q: number, r: number, s: number, k: number, sh: number) => rotl((p + H(q, r, s) + X[k]! + 0x6ed9eba1) | 0, sh);
    for (const k of [0, 4, 8, 12]) {
      a = r1(a, b, c, d, k, 3); d = r1(d, a, b, c, k + 1, 7); c = r1(c, d, a, b, k + 2, 11); b = r1(b, c, d, a, k + 3, 19);
    }
    for (const k of [0, 1, 2, 3]) {
      a = r2(a, b, c, d, k, 3); d = r2(d, a, b, c, k + 4, 5); c = r2(c, d, a, b, k + 8, 9); b = r2(b, c, d, a, k + 12, 13);
    }
    for (const k of [0, 2, 1, 3]) {
      a = r3(a, b, c, d, k, 3); d = r3(d, a, b, c, k + 8, 9); c = r3(c, d, a, b, k + 4, 11); b = r3(b, c, d, a, k + 12, 15);
    }
    a = (a + aa) | 0; b = (b + bb) | 0; c = (c + cc) | 0; d = (d + dd) | 0;
  }
  const out = Buffer.alloc(16);
  [a, b, c, d].forEach((v, i) => out.writeInt32LE(v, i * 4));
  return out;
}

export interface FakeServices {
  ct: FakeChurchTools;
  backend: FakeBackend;
  controlUrl: string;
  stop(): Promise<void>;
}

/** Starts both fakes and the control server, writes everything ct-radius and the run need into `dir`. */
export async function startFakeServices(dirArg: string): Promise<FakeServices> {
  const dir = resolve(dirArg);
  mkdirSync(join(dir, "cache"), { recursive: true });

  const secrets = {
    CT_API_TOKEN: sentinel("CT_API_TOKEN"),
    decryptionKeyPassphrase: sentinel("decryptionKeyPassphrase"),
    machineKeyPassphrase: sentinel("machineKeyPassphrase"),
    annaPassword: sentinel("annaPassword"),
    benPassword: sentinel("benPassword"),
    annaPasswordChanged: sentinel("annaPasswordChanged"),
    guestPassword1: sentinel("guestPassword1"),
    guestPassword2: sentinel("guestPassword2"),
    guestPassword3: sentinel("guestPassword3")
  };
  const passwordNames = ["annaPassword", "benPassword", "annaPasswordChanged", "guestPassword1", "guestPassword2", "guestPassword3"] as const;
  const ntHashes = Object.fromEntries(passwordNames.map((n) => [n, ntHash(secrets[n])]));

  // TLS for both fakes; ct-radius trusts ca.pem through NODE_EXTRA_CA_CERTS
  const ca = makeTestCa();
  const caServer = ca.serverOptions(["127.0.0.1"]);
  writeFileSync(join(dir, "ca.pem"), ca.caPem);

  // Decryption key (ct-pass-store's RSA key pair, 4096 bit as there) and the machine key, both encrypted
  const decryptionKeyPath = join(dir, "decryption.pem");
  const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 4096 });
  writeFileSync(
    decryptionKeyPath,
    rsa.privateKey.export({ format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase: secrets.decryptionKeyPassphrase }),
    { mode: 0o600 }
  );
  const encrypt = (password: string): string =>
    crypto.publicEncrypt({ key: rsa.publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(password, "utf8")).toString("base64");

  const machineKeyPath = join(dir, "machine-client.pem");
  generateMachineKey(machineKeyPath, secrets.machineKeyPassphrase);
  const machinePublicKey = crypto.createPublicKey(
    crypto.createPrivateKey({ key: readFileSync(machineKeyPath, "utf8"), passphrase: secrets.machineKeyPassphrase })
  );

  // ChurchTools
  const users = {
    anna: { username: "anna.test", personId: 101 },
    ben: { username: "ben.test", personId: 102 },
    guestValid: { username: `${GUEST_PREFIX}gast1` },
    guestExpired: { username: `${GUEST_PREFIX}gast2` },
    guestVlanNotAllowed: { username: `${GUEST_PREFIX}gast3` },
    guestUnknown: { username: `${GUEST_PREFIX}gast9` }, // has the prefix, but no guest record
    unknown: { username: "nobody.test" }
  };
  const ct = await FakeChurchTools.start({ caServer, token: secrets.CT_API_TOKEN });
  ct.addPerson({ id: users.anna.personId, username: users.anna.username, firstName: "Anna", lastName: "Test" });
  ct.addPerson({ id: users.ben.personId, username: users.ben.username, firstName: "Ben", lastName: "Test" });
  ct.addPerson({ id: 103, username: "carl.test", firstName: "Carl", lastName: "Test" }); // in no configured group
  ct.addGroup(ACCESS_GROUP, [
    { personId: users.ben.personId, groupMemberStatus: "active" },
    { personId: 103, groupMemberStatus: "requested" }
  ]);
  ct.addGroup(VLAN_GROUP, [{ personId: users.anna.personId, groupMemberStatus: "active" }]);
  ct.addModule("ctradius", EXTENSION_MODULE_ID);
  ct.addCategory(EXTENSION_MODULE_ID, { id: 71, shorty: "guests", name: "guests" });
  ct.addCategory(EXTENSION_MODULE_ID, { id: 72, shorty: "settings", name: "settings" });
  const now = Date.now();
  const guest = (username: string, password: string, fromMs: number, toMs: number, assignedVlan: number) =>
    JSON.stringify({ username, password, valid: { from: new Date(now + fromMs).toISOString(), to: new Date(now + toMs).toISOString() }, assignedVlan, comment: "e2e" });
  ct.setValues(EXTENSION_MODULE_ID, 71, [
    { id: 711, value: guest(users.guestValid.username, secrets.guestPassword1, -DAY_MS, DAY_MS / 24, GUEST_VLAN) },
    { id: 712, value: guest(users.guestExpired.username, secrets.guestPassword2, -10 * DAY_MS, -DAY_MS, GUEST_VLAN) },
    { id: 713, value: guest(users.guestVlanNotAllowed.username, secrets.guestPassword3, -DAY_MS, DAY_MS, GUEST_VLAN_NOT_ALLOWED) },
    ...PROBE_NAMES.map((name, i) => ({ id: 730 + i, value: guest(name, secrets.guestPassword1, -DAY_MS, DAY_MS, GUEST_VLAN) }))
  ]);
  ct.setValues(EXTENSION_MODULE_ID, 72, [{ id: 721, value: JSON.stringify({ usernamePrefix: GUEST_PREFIX }) }]);

  // Backend
  const backend = await FakeBackend.start({ caServer, audience: "pending" });
  backend.audience = backend.url;
  backend.addMachineClient({ id: MACHINE_CLIENT_ID, publicKey: machinePublicKey, permissions: ["entries:read"] });
  backend.setEntry(users.anna.personId, encrypt(secrets.annaPassword));
  backend.setEntry(users.ben.personId, encrypt(secrets.benPassword));

  // ct-radius' config (no secret in it) and env
  const config = {
    allowRequestedVlan: true,
    vlanSeparator: "#",
    modules: ["ct-groups", "ct-guests"],
    "ct-groups": {
      wifiAccessGroups: [ACCESS_GROUP],
      includeAssignmentGroupsInAccessGroups: true,
      pathToCacheFile: join(dir, "cache", "groups-cache.sqlite"),
      maxSnapshotAgeSeconds: SNAPSHOT_MAX_AGE_SECONDS,
      credentials: {
        usernameFieldName: "cmsUserId",
        pathToPrivateDecryptionKey: decryptionKeyPath,
        backendUrl: backend.url,
        machineClientId: MACHINE_CLIENT_ID,
        pathToMachineClientKey: machineKeyPath
      },
      vlanMapping: { assignments: [{ group: VLAN_GROUP, vlan: MEMBER_VLAN }] }
    },
    "ct-guests": {
      cachePath: join(dir, "cache", "guest-cache.sqlite"),
      vlansRequired: false,
      allowedVlans: [30, GUEST_VLAN]
    }
  };
  writeFileSync(join(dir, "config.json"), JSON.stringify(config, null, 2) + "\n");
  writeFileSync(
    join(dir, ".env"),
    [
      `CT_SERVER_URL="${ct.url}"`,
      `CT_API_TOKEN="${secrets.CT_API_TOKEN}"`,
      `CT_GROUPS_PRIVATE_DECRYPTION_KEY_PWD="${secrets.decryptionKeyPassphrase}"`,
      `CT_GROUPS_MACHINE_CLIENT_KEY_PWD="${secrets.machineKeyPassphrase}"`,
      ""
    ].join("\n"),
    { mode: 0o600 }
  );
  writeFileSync(join(dir, "sentinels.json"), JSON.stringify({ secrets, ntHashes }, null, 2) + "\n", { mode: 0o600 });
  writeFileSync(
    join(dir, "seed.json"),
    JSON.stringify({ users, probeNames: PROBE_NAMES, memberVlan: MEMBER_VLAN, guestVlan: GUEST_VLAN, snapshotMaxAgeSeconds: SNAPSHOT_MAX_AGE_SECONDS }, null, 2) + "\n"
  );

  // Control server
  const control = createServer((req, res) => void handleControl(req, res, { ct, backend, encrypt }));
  await new Promise<void>((ok, fail) => {
    control.once("error", fail);
    control.listen(0, "127.0.0.1", ok);
  });
  const controlUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}`;
  // Last, and atomically: its presence means everything else is ready
  writeFileSync(join(dir, "control.url.tmp"), controlUrl);
  renameSync(join(dir, "control.url.tmp"), join(dir, "control.url"));

  return {
    ct,
    backend,
    controlUrl,
    async stop() {
      await Promise.all([ct.stop(), backend.stop(), closeServer(control)]);
    }
  };
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((ok) => {
    server.close(() => ok());
    server.closeAllConnections();
  });
}

async function handleControl(
  req: IncomingMessage,
  res: ServerResponse,
  s: { ct: FakeChurchTools; backend: FakeBackend; encrypt: (pw: string) => string }
): Promise<void> {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  let body: any;
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    body = text === "" ? undefined : JSON.parse(text);
  } catch {
    return send(400, { error: "body is not JSON" });
  }
  const route = `${req.method} ${req.url}`;
  switch (route) {
    case "GET /calls":
      return send(200, { ct: s.ct.callsByPath(), backend: s.backend.calls() });
    case "POST /reset-calls":
      s.ct.resetCalls();
      s.backend.resetCalls();
      return send(200, { ok: true });
    case "POST /down":
      if (typeof body?.down !== "boolean" || (body?.service !== "ct" && body?.service !== "backend")) {
        return send(400, { error: 'expected {"service":"ct"|"backend","down":bool}' });
      }
      (body.service === "ct" ? s.ct : s.backend).down = body.down;
      return send(200, { ok: true });
    case "POST /set-password":
      if (!Number.isSafeInteger(body?.personId) || body.personId <= 0 || typeof body?.password !== "string" || body.password === "") {
        return send(400, { error: 'expected {"personId":n,"password":s}' });
      }
      s.backend.setEntry(body.personId, s.encrypt(body.password));
      return send(200, { ok: true });
    case "POST /machine-client": {
      if (typeof body?.id !== "string" || body.id === "" || typeof body?.publicKey !== "string") {
        return send(400, { error: 'expected {"id":s,"publicKey":s}' });
      }
      let publicKey: crypto.KeyObject;
      try {
        publicKey = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: body.publicKey }, format: "jwk" });
      } catch {
        return send(400, { error: "publicKey is not an Ed25519 key in base64url" });
      }
      s.backend.addMachineClient({ id: body.id, publicKey, permissions: ["entries:read"] });
      return send(200, { ok: true });
    }
    default:
      return send(404, { error: `unknown endpoint ${route}` });
  }
}

async function main(argv: string[]): Promise<void> {
  const i = argv.indexOf("--dir");
  const dir = i >= 0 ? argv[i + 1] : undefined;
  if (!dir) {
    console.error("usage: npx tsx tests/e2e/fakeServices.ts --dir <dir>");
    process.exit(2);
  }
  const services = await startFakeServices(dir);
  const shutdown = () => {
    void services.stop().then(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
