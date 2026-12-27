import { createHash } from "node:crypto";
import { containsUnsafeChars, MAX_PASSWORD_LENGTH } from "./isAllowedString.js";

export interface VlanAttributes {
  tunnelType: number;
  tunnelMediumType: number;
  tunnelPrivateGroupId: number;
}

/**
 * Base class for all RADIUS responses
 */
export abstract class RadiusResponse {
  abstract toString(): string;

  /** The cleaned-up username this answer decides about; undefined: not set, null: the name is malformed. */
  protected decidedName: string | null | undefined;

  /**
   * Marks this as a decision about a name, not a technical failure: FreeRADIUS counts failed logins with it
   * (freeradius-configs/ct_login_limits). `username`: as cleaned up by CtAuthProvider, so that all spellings of a name
   * count together; null for a malformed one.
   */
  decidedFor(username: string | null): this {
    this.decidedName = username;
    return this;
  }

  /** The name as a hash: it needs no escaping, and FreeRADIUS builds the same one (`%{sha256:...}`). */
  protected formatAccount(): string[] {
    if (typeof this.decidedName !== "string") return [];
    return [`Ct-Account := "${createHash("sha256").update(this.decidedName, "utf8").digest("hex")}"`];
  }

  protected formatVlan(vlan?: VlanAttributes): string {
    if (!vlan) return "";

    const lines: string[] = [];

    if (vlan.tunnelType !== undefined) {
      lines.push(`Ct-Tunnel-Type := ${vlan.tunnelType}`);
    }
    if (vlan.tunnelMediumType !== undefined) {
      lines.push(`Ct-Tunnel-Medium-Type := ${vlan.tunnelMediumType}`);
    }
    if (vlan.tunnelPrivateGroupId !== undefined) {
      lines.push(`Ct-Tunnel-Private-Group-Id := ${vlan.tunnelPrivateGroupId}`);
    }

    return lines.join("\n");
  }
}

/**
 * Reject response
 */
export class RejectResponse extends RadiusResponse {
  toString(): string {
    const marker = this.decidedName === undefined ? [] : ["Ct-Rejected := 1"];
    return ["Auth-Type := Reject", ...marker, ...this.formatAccount()].join("\n");
  }
}

/** The session limit of a guest with an end date while `sessionTimeoutSeconds` is 0: some devices read it as signed. */
const LONGEST_SESSION_SECONDS = 30 * 86_400;
const MAX_UINT32 = 0xffffffff;

/**
 * Challenge response (cleartext password). FreeRADIUS turns the session limit and the end date into the accept's
 * Session-Timeout (freeradius-configs/inner-tunnel).
 */
export class ChallengeResponse extends RadiusResponse {
  constructor(
    public cleartextPassword: string,
    public vlan?: VlanAttributes,
    /** The access ends then (a guest's end date). */
    public validUntil?: Date
  ) {
    super();

    if (containsUnsafeChars(this.cleartextPassword)) {
      throw new Error(
        "Cleartext password contains unsafe characters for RADIUS configuration"
      );
    }
    if (this.cleartextPassword.length > MAX_PASSWORD_LENGTH) {
      throw new Error(`Cleartext password is longer than ${MAX_PASSWORD_LENGTH} characters`);
    }
  }

  private sessionSeconds: number | undefined;

  /** Limits the session to `seconds`; 0: only `validUntil` limits it. Not called: no session lines. */
  limitSession(seconds: number): void {
    this.sessionSeconds = seconds;
  }

  private formatSession(): string[] {
    if (this.sessionSeconds === undefined) return [];
    const seconds = this.sessionSeconds > 0 ? this.sessionSeconds : this.validUntil && LONGEST_SESSION_SECONDS;
    return [
      ...(seconds === undefined ? [] : [`Ct-Session-Timeout := ${seconds}`]),
      ...(this.validUntil === undefined
        ? []
        : [`Ct-Valid-Until := ${Math.min(Math.floor(this.validUntil.getTime() / 1000), MAX_UINT32)}`])
    ];
  }

  toString(): string {
    // We escape the sequence to prevent any critical chars in the password to be rejected...
    const lines = [`Cleartext-Password := "${this.cleartextPassword}"`];

    const vlanStr = this.formatVlan(this.vlan);
    if (vlanStr) lines.push(vlanStr);
    lines.push(...this.formatSession(), ...this.formatAccount());

    return lines.join("\n");
  }
}
