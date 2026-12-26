import { containsUnsafeChars } from "./isAllowedString.js";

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
    return "Auth-Type := Reject";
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
    lines.push(...this.formatSession());

    return lines.join("\n");
  }
}
