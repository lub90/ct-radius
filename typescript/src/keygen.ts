import fs from "fs";
import crypto from "crypto";
import dotenv from "dotenv";
import { Command } from "commander";
import { publicKeyBase64Url } from "./core/modules/ct-groups/MachineToken.js";

const PASSPHRASE_ENV = "CT_GROUPS_MACHINE_CLIENT_KEY_PWD";
const CLIENT_ID_PATTERN = /^[a-z0-9-]{3,40}$/;

/**
 * Creates an Ed25519 key as encrypted PKCS#8 PEM (mode 0600, never overwrites).
 */
export function generateMachineKey(outPath: string, passphrase: string): { publicKey: string } {
  if (!passphrase) {
    throw new Error("A non-empty passphrase is required");
  }
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const pem = privateKey.export({
    format: "pem",
    type: "pkcs8",
    cipher: "aes-256-cbc",
    passphrase,
  });
  fs.writeFileSync(outPath, pem, { mode: 0o600, flag: "wx" });
  return { publicKey: publicKeyBase64Url(privateKey) };
}

/** Runs `keygen`; argv are the arguments after the word "keygen". Returns the exit code. */
export async function runKeygen(argv: string[]): Promise<number> {
  const program = new Command();
  program
    .name("keygen")
    .exitOverride()
    .configureOutput({ writeErr: (s) => console.error(s.trim()) })
    .requiredOption("--out <path>", "Where to write the encrypted private key")
    .option("--env <path>", "Path to your .env file")
    .option("--client-id <id>", "Machine client id", "ct-radius");

  try {
    program.parse(argv, { from: "user" });
  } catch (e) {
    // commander reports --help as exit code 0
    return (e as { exitCode?: number })?.exitCode ?? 1;
  }
  const opts = program.opts<{ out: string; env?: string; clientId: string }>();

  if (!CLIENT_ID_PATTERN.test(opts.clientId)) {
    console.error(`Invalid --client-id "${opts.clientId}": must match ${CLIENT_ID_PATTERN}`);
    return 1;
  }
  if (opts.env) {
    dotenv.config({ path: opts.env, quiet: true });
  }
  const passphrase = process.env[PASSPHRASE_ENV];
  if (!passphrase) {
    console.error(`Environment variable ${PASSPHRASE_ENV} is not set`);
    return 1;
  }

  let publicKey: string;
  try {
    ({ publicKey } = generateMachineKey(opts.out, passphrase));
  } catch (e) {
    console.error(`Key generation failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  console.log(`Private key written to ${opts.out}`);
  console.log(`Client id:   ${opts.clientId}`);
  console.log(`Permission:  entries:read`);
  console.log(`Public key:  ${publicKey}`);
  console.log("Register this client id and public key on ct-pass-store's access page.");
  return 0;
}
