import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

// Catches also the methods eapol_test can't ask for; the logins themselves are in run-eap-tests.sh (scenarios 40, 42)
describe("the EAP methods FreeRADIUS offers", () => {
  const text = fs.readFileSync(path.join(__dirname, "../../../freeradius-configs/eap"), "utf8").replace(/#.*$/gm, "");

  /** The blocks directly inside each eap instance, e.g. { eap: ["peap"] } */
  const instances: Record<string, string[]> = {};
  const stack: string[] = [];
  for (const m of text.matchAll(/([\w-]+(?:[ \t]+[\w-]+)?)[ \t]*\{|\$\{[^}]*\}|\$ENV\{[^}]*\}|\}/g)) {
    if (m[0] === "}") stack.pop();
    else if (m[1]) {
      if (stack.length === 0) instances[m[1]] = [];
      else if (stack.length === 1) instances[stack[0]].push(m[1]);
      stack.push(m[1]);
    }
  }

  it("are PEAP outside the tunnel and MSCHAPv2 inside", () => {
    expect(stack).toEqual([]);
    expect(instances).toEqual({ eap: ["tls-config tls-common", "peap"], "eap inner-eap": ["mschapv2"] });
  });
});
