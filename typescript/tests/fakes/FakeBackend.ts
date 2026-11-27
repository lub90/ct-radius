import crypto from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:https";
import type { AddressInfo } from "node:net";
import { SignJWT, compactVerify, decodeProtectedHeader } from "jose";
import { CT_GROUPS } from "../../src/core/modules/ct-groups/constants.js";

/**
 * The problem types of ct-pass-store the fake can answer, with the real status of each
 * (ct-pass-store backend/src/Http/Problem/ProblemType.php:16-45 for slugs, :54-69 for statuses).
 */
export const BACKEND_PROBLEMS = {
  "https-required": 400,
  "invalid-id": 400,
  "invalid-body": 400,
  "oauth-code-invalid": 400,
  "primary-password-required": 400,
  "custom-password-not-allowed": 400,
  "password-invalid": 400,
  "missing-token": 401,
  "invalid-token": 401,
  "token-expired": 401,
  "no-service-access": 403,
  forbidden: 403,
  "invalid-primary-password": 403,
  "not-found": 404,
  "entry-not-found": 404,
  "person-not-found": 404,
  "method-not-allowed": 405,
  "cleanup-running": 409,
  "payload-too-large": 413,
  "unsupported-media-type": 415,
  "too-many-attempts": 429,
  "cleanup-too-soon": 429,
  "already-configured": 409,
  "setup-check-failed": 422,
  "not-configured": 503,
  misconfigured: 500,
  "internal-error": 500,
  "upstream-unavailable": 502,
  "upstream-invalid": 502,
  "upstream-rate-limited": 503
} as const;
export type BackendProblemSlug = keyof typeof BACKEND_PROBLEMS;

/** MachineTokens::MAX_LIFETIME_SECONDS (backend/src/Application/Auth/MachineTokens.php:25). */
const MAX_LIFETIME_SECONDS = 300;
/** TokenRules::LEEWAY_SECONDS (backend/src/Application/Auth/TokenRules.php:15). */
const LEEWAY_SECONDS = 30;
const PERMISSION_READ_ENTRIES = "entries:read";

export interface MachineClientSpec {
  id: string;
  publicKey: crypto.KeyObject;
  permissions: string[];
}

/** Signs a machine token like ct-radius does, with claims that tests can bend. */
export async function signTestToken(
  key: crypto.KeyObject,
  clientId: string,
  opts: { aud: string; expSecondsFromNow?: number; lifetimeSeconds?: number; jti?: string; nbfSecondsFromNow?: number }
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + (opts.expSecondsFromNow ?? 60);
  const iat = exp - (opts.lifetimeSeconds ?? 60);
  const jwt = new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: clientId })
    .setIssuer(clientId)
    .setSubject(clientId)
    .setAudience(opts.aud)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .setJti(opts.jti ?? crypto.randomBytes(16).toString("hex"));
  if (opts.nbfSecondsFromNow !== undefined) jwt.setNotBefore(now + opts.nbfSecondsFromNow);
  return await jwt.sign(key);
}

class Refusal extends Error {
  constructor(readonly slug: BackendProblemSlug, readonly detail: string) {
    super(detail);
  }
}

/**
 * A https stand-in for ct-pass-store's `GET /v1/entries/{id}`. Tokens are verified in the order of the real
 * MachineTokens::verify: registered client (kid), signature, claims, expiry, replay. Everything else a real
 * backend would refuse is answered with the real problem slug and status.
 */
export class FakeBackend {
  down = false;
  /** Test hook: requests are taken but never answered (the client's timeout must end them). */
  stalled = false;
  /** The `aud` that tokens must carry (the backend's own URL, trailing slash ignored). */
  audience: string;
  readonly url: string;

  private readonly clients = new Map<string, MachineClientSpec>();
  private readonly entries = new Map<number, string>();
  private readonly people = new Set<number>();
  private readonly seenJti = new Set<string>();
  private forced: BackendProblemSlug | undefined;
  private raw: { status: number; body: string; contentType: string | undefined } | undefined;
  private callCount = 0;
  private readonly authorizations: Array<string | undefined> = [];

  private constructor(private readonly server: Server, audience: string, port: number) {
    this.audience = audience;
    this.url = `https://127.0.0.1:${port}`;
  }

  static async start(opts: { caServer: { key: string; cert: string }; audience: string }): Promise<FakeBackend> {
    let fake: FakeBackend | undefined;
    const server = createServer(opts.caServer, (req, res) => void fake!.handle(req, res));
    server.on("secureConnection", (socket) => {
      if (fake?.down) socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    fake = new FakeBackend(server, opts.audience, (server.address() as AddressInfo).port);
    return fake;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  calls(): number {
    return this.callCount;
  }

  resetCalls(): void {
    this.callCount = 0;
  }

  /** The Authorization header of every request so far (undefined when a request had none). */
  seenAuthorizations(): Array<string | undefined> {
    return [...this.authorizations];
  }

  addMachineClient(c: MachineClientSpec): void {
    this.clients.set(c.id, c);
  }

  /** The person gets an entry (and exists, as in ChurchTools). */
  setEntry(personId: number, secondaryPwd: string): void {
    this.people.add(personId);
    this.entries.set(personId, secondaryPwd);
  }

  removeEntry(personId: number): void {
    this.entries.delete(personId);
  }

  /** The person exists in ChurchTools but has no entry unless setEntry says so. */
  knownPerson(personId: number): void {
    this.people.add(personId);
  }

  /** Test hook: every authenticated request is answered with this problem; undefined switches it off. */
  forceProblem(slug: BackendProblemSlug | undefined): void {
    this.forced = slug;
  }

  /**
   * Test hook: every authenticated request gets exactly this answer (status, `type` URI, content type; undefined
   * content type means a plain non-problem answer). Switch off with undefined.
   */
  forceRaw(answer: { status: number; type?: string; contentType?: string } | undefined): void {
    this.raw = answer && {
      status: answer.status,
      body: JSON.stringify({ type: answer.type, title: "forced", status: answer.status, detail: "Forced by the test." }),
      contentType: answer.contentType
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.callCount++;
    this.authorizations.push(req.headers.authorization);
    if (this.down) {
      req.socket.destroy();
      return;
    }
    if (this.stalled) return;
    try {
      const url = new URL(req.url ?? "/", this.url);
      const m = url.pathname.match(/^\/v1\/entries\/([^/]*)$/);
      if (!m) throw new Refusal("not-found", "Unknown endpoint.");
      if (req.method !== "GET") throw new Refusal("method-not-allowed", "Only GET is allowed.");

      const principal = await this.authenticate(req.headers.authorization);
      if (this.raw) {
        res.writeHead(this.raw.status, this.raw.contentType ? { "content-type": this.raw.contentType } : {});
        res.end(this.raw.body);
        return;
      }
      if (this.forced) throw new Refusal(this.forced, "Forced by the test.");

      // PathId::parse (backend/src/Http/PathId.php:20-27): positive decimal, no sign, no leading zeros.
      if (!/^[1-9]\d{0,17}$/.test(m[1]!)) throw new Refusal("invalid-id", "The person ID must be a positive whole number in decimal notation.");
      const personId = Number(m[1]);

      // AccessPolicy::mayRead (backend/src/Domain/AccessPolicy.php:20-25): machine clients need entries:read.
      if (!principal.permissions.includes(PERMISSION_READ_ENTRIES)) throw new Refusal("forbidden", `You aren't allowed to access the entry of person ${personId}.`);
      // GetPassword::execute (backend/src/Application/GetPassword.php:32-40): person check first, then the entry.
      if (!this.people.has(personId)) throw new Refusal("person-not-found", `Person ${personId} doesn't exist in ChurchTools or is archived.`);
      const pwd = this.entries.get(personId);
      if (pwd === undefined) throw new Refusal("entry-not-found", `Person ${personId} has no secondary password.`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ secondaryPwd: pwd }));
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      const status = BACKEND_PROBLEMS[e.slug];
      res.writeHead(status, { "content-type": "application/problem+json" });
      res.end(JSON.stringify({ type: CT_GROUPS.PROBLEM_TYPE_BASE + e.slug, title: e.slug, status, detail: e.detail }));
    }
  }

  /** AuthMiddleware (backend/src/Http/Middleware/AuthMiddleware.php:43-66) plus MachineTokens::verify. */
  private async authenticate(header: string | undefined): Promise<MachineClientSpec> {
    if (header === undefined) throw new Refusal("missing-token", "The request needs an Authorization header with a bearer token.");
    const match = /^bearer ([^\s,]+)$/i.exec(header);
    if (!match) throw new Refusal("invalid-token", 'The Authorization header must be "Bearer <token>".');
    const token = match[1]!;
    const invalid = (): Refusal => new Refusal("invalid-token", "The access token is invalid.");

    let kid: string | undefined;
    try {
      const h = decodeProtectedHeader(token);
      if (h.alg !== "EdDSA") throw invalid();
      kid = h.kid;
    } catch {
      throw invalid();
    }
    if (kid === undefined) throw invalid();
    const client = this.clients.get(kid);
    if (!client) throw invalid();

    let claims: Record<string, unknown>;
    try {
      const { payload } = await compactVerify(token, client.publicKey, { algorithms: ["EdDSA"] });
      claims = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      throw invalid();
    }

    const now = Math.floor(Date.now() / 1000);
    const { iss, sub, aud, iat, exp, jti } = claims;
    const valid =
      iss === client.id &&
      sub === client.id &&
      typeof aud === "string" && aud !== "" && aud.replace(/\/+$/, "") === this.audience.replace(/\/+$/, "") &&
      Number.isInteger(iat) && Number.isInteger(exp) &&
      (exp as number) > (iat as number) && (exp as number) - (iat as number) <= MAX_LIFETIME_SECONDS &&
      (iat as number) <= now + LEEWAY_SECONDS &&
      (claims.nbf === undefined || (Number.isInteger(claims.nbf) && (claims.nbf as number) <= now + LEEWAY_SECONDS)) &&
      typeof jti === "string" && jti.length >= 16 && jti.length <= 128;
    if (!valid) throw invalid();

    // Expiry is reported only for a token with a valid signature and claims, with the leeway of firebase/php-jwt (JWT.php:169 nbf, :189 exp: now - leeway >= exp).
    if (now - LEEWAY_SECONDS >= (exp as number)) throw new Refusal("token-expired", "The access token has expired. Sign a new one.");

    const key = `${client.id}:${jti as string}`;
    if (this.seenJti.has(key)) throw invalid();
    this.seenJti.add(key);
    return client;
  }
}
