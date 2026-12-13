# Guest Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Guests whose settings allow it can always log in, admins see why when they can't, VLAN 0 works, and faulty single entries no longer block a whole refresh.

**Architecture:** Small fixes where each rule lives: `RadiusResponse` (VLAN 0), ct-guests (rules, rejects, warnings), both snapshot loaders (skip faulty entries with a format-change guard), and the extension's guest form (pure functions extracted into one module and unit-tested with vitest).

**Tech Stack:** TypeScript (Node 24 ESM, vitest 4, zod 4) in `typescript/`; Vue 3 + Vuetify + Vite in `extension/`; FreeRADIUS test script with `eapol_test`.

**Spec:** [docs/superpowers/specs/2026-11-15-guest-fixes-design.md](../specs/2026-11-15-guest-fixes-design.md).

## Global Constraints

- `allowedVlans` empty = **no VLAN allowed**. `vlansRequired: true` = every guest needs a VLAN from `allowedVlans`.
- **VLAN 0 is a valid VLAN** everywhere; never test a VLAN ID for truthiness.
- Faulty single entries are **skipped with an `error` log**, in ct-guests and ct-groups. The refresh still **fails** (old snapshot kept) when an answer isn't a list, or when a non-empty list has no usable entry; zero persons stays an error.
- A guest VLAN rule violation is a `RejectResponse` plus an `info` log, not a thrown error.
- The extension's allowed password characters are ct-radius' set from `typescript/src/types/isAllowedString.ts` (imported, not copied).
- Tests are local only. Never contact ChurchTools or the backend.
- Baselines: `cd typescript && npx vitest run` → 25 files, 480 passing; `npx tsc --noEmit` clean; `cd extension && npx vue-tsc --noEmit` (or `npm run build`) clean; `bash freeradius-configs/tests/run-eap-tests.sh` → 11 scenarios pass.

## Review Focus

1. **Extension settings with custom `specialChars` containing a character ct-radius refuses** (e.g. `#`): the form must not accept, and the generator must not produce, that character. Task 4, `custom special characters are limited to ct-radius' set`.
2. **A guest saved earlier with `assignedVlan: null` while `vlansRequired` is on:** treated as "no VLAN", so it's rejected with the "VLAN required" `info` log, not skipped as faulty. Task 2, `null VLAN with vlansRequired is a normal reject`.
3. **Requested VLAN 0** (`alice#0`) for a member whose assignment is VLAN 0: accepted with `Ct-Tunnel-Private-Group-Id := 0`. Task 1, `requested VLAN 0 is honored`.
4. **Daylight-saving boundary in the form:** a validity time on the last Sunday of March/October round-trips unchanged through display and edit. Task 4, `local time round-trip across DST`.
5. **Every member entry of one group faulty, the other groups fine:** the refresh fails (format guard), not "that group is empty". Task 3, `all entries of a group invalid fails the refresh`.

---

### Task 1: VLAN 0 works end to end

**Files:**
- Modify: `typescript/src/types/RadiusResponse.ts:20-35` (`formatVlan`)
- Check and, if needed, modify: `typescript/src/core/modules/ct-groups/CtGroupsModule.ts` (`getVlan`, the `ChallengeResponse` construction), `typescript/src/core/modules/ct-guests/CtGuestsModule.ts`
- Modify: `freeradius-configs/tests/fake-ct-radius.sh` (new mode `vlan0`), `freeradius-configs/tests/run-eap-tests.sh` (new scenario)
- Check: `freeradius-configs/inner-tunnel` guard `if (&control:Ct-Tunnel-Private-Group-Id)`; change it only if the new scenario fails
- Test: `typescript/tests/types/ChallengeResponse.test.ts`, `typescript/tests/core/modules/ct-groups/CtGroupsModule/CtGroupsModule.authorize.test.ts`, `typescript/tests/core/modules/ct-guests/CtGuestsModule/CtGuestsModule.authorize.test.ts`

**Interfaces:**
- Produces: `formatVlan` emits all three lines whenever `vlan` is given, with `!== undefined` checks, so `tunnelPrivateGroupId: 0` prints `Ct-Tunnel-Private-Group-Id := 0`.

- [ ] **Step 1: Write the failing tests**

- `ChallengeResponse with VLAN 0 prints the group id line`: `new ChallengeResponse("Test1234!pass", { tunnelType: 13, tunnelMediumType: 6, tunnelPrivateGroupId: 0 }).toString()` contains `Ct-Tunnel-Private-Group-Id := 0`.
- ct-groups:
  - `defaultVlan 0 is assigned`;
  - `assignment to VLAN 0 is assigned`;
  - `requested VLAN 0 is honored`: the member is in the group assigned to VLAN 0 and requests 0 → `ChallengeResponse` with VLAN 0.
- ct-guests: `guest with VLAN 0 in allowedVlans gets VLAN 0`.
- FreeRADIUS script, scenario 12: fake mode `vlan0` prints `Ct-Tunnel-Private-Group-Id := 0` → SUCCESS, calls=1, attribute 81 value `30` (hex of "0").

- [ ] **Step 2: Run to verify failure**

Run: `cd typescript && npx vitest run tests/types tests/core/modules`
Expected: the VLAN 0 output assertions FAIL.

Then run: `bash freeradius-configs/tests/run-eap-tests.sh`
Expected: scenario 12 fails, because no VLAN 0 line is printed by the fake in the RED state. If it already passes because the fake prints it, the TypeScript tests carry the RED.

- [ ] **Step 3: Implement**

Fix every truthiness check on VLAN IDs that you find.

- [ ] **Step 4: Run all**

Run the full vitest suite, `tsc --noEmit` and the FreeRADIUS script.
Expected: all PASS, 12 scenarios.

- [ ] **Step 5: Commit**

Message: `VLAN 0 is a valid VLAN in RADIUS answers, ct-groups and ct-guests`.

---

### Task 2: ct-guests VLAN rules

**Files:**
- Modify: `typescript/src/core/modules/ct-guests/CtGuestsConfigSchema.ts`, `CtGuestsModule.ts`, `GuestUser.ts`, `loadGuestsSnapshot.ts`
- Test: `typescript/tests/core/modules/ct-guests/**`

**Interfaces:**
- `GuestUserSchema.assignedVlan`: accepts a non-negative integer, `undefined`, or `null`. `null` is transformed to `undefined`.
- Config: when `vlansRequired === true` and `allowedVlans.length === 0` → validation error `vlansRequired is true but allowedVlans is empty: no guest could ever log in. Add VLANs to allowedVlans or set vlansRequired to false.`
- `authorize`: the two VLAN rule violations return `RejectResponse` and log `info`:
  - `Guest user '<name>' has no VLAN assigned, but VLANs are required - denying access`;
  - `Guest user '<name>' is assigned to VLAN <n>, which is not in allowedVlans - denying access`.
- `loadGuestsSnapshot(client, logger, rules: { allowedVlans: number[]; vlansRequired: boolean })`: after parsing, it logs one `warning` per guest that `authorize` would reject for a VLAN rule, naming the guest and the rule.

- [ ] **Step 1: Write the failing tests**

- `vlansRequired with empty allowedVlans is a startup error` (message contains both setting names).
- `null VLAN is no VLAN` (guest with `assignedVlan: null`, not required → accepted without VLAN attributes).
- `null VLAN with vlansRequired is a normal reject`.
- `VLAN not in allowedVlans is a normal reject, logged as info`: no exception; `logger.error` is not called.
- `empty allowedVlans rejects a guest with a VLAN, accepts one without`.
- `refresh warns about guests the VLAN rules would reject`.

- [ ] **Step 2: Run to verify failure**

Run: `cd typescript && npx vitest run tests/core/modules/ct-guests`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `ct-guests: VLAN rules give clear rejects, null means no VLAN, startup check, refresh warnings`.

---

### Task 3: Skip faulty single entries in both loaders

**Files:**
- Modify: `typescript/src/core/modules/ct-guests/loadGuestsSnapshot.ts`, `typescript/src/core/modules/ct-groups/loadGroupsSnapshot.ts`
- Test: `typescript/tests/core/modules/ct-guests/loadGuestsSnapshot.test.ts`, `typescript/tests/core/modules/ct-groups/loadGroupsSnapshot.test.ts`

**Interfaces:**
- Guests:
  - An invalid record (bad JSON, schema error) is skipped. It's logged as an `error` naming the username if it can be read, otherwise the KV value `id`. The log never contains the password.
  - The answer isn't an array → throw.
  - Non-empty answer with zero valid records → throw `no valid guest record among <n>`.
  - An empty array is still valid.
- Groups:
  - A member entry without a usable `personId`/`groupMemberStatus` is skipped. It's logged as an `error` with the group ID and the entry index.
  - The members answer isn't an array → throw (as today).
  - A non-empty members list with zero usable entries → throw, naming the group.
  - A 404 on a group stays "empty group + error".

- [ ] **Step 1: Write the failing tests**

- `invalid guest record is skipped, the others load` (the error log doesn't contain the password string);
- `all guest records invalid fails the refresh`;
- `invalid member entry is skipped, the group's other members load`;
- `all entries of a group invalid fails the refresh`;
- Update the existing `unrecognized member entry fails the refresh` test to match the new rule: one bad entry among good ones is skipped; a single bad entry alone fails.

- [ ] **Step 2: Run to verify failure**

Run the two test files.
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run all**

Run: `npx vitest run && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

Message: `loaders: skip and log faulty single entries; still fail when no entry is usable`.

---

### Task 4: Extension guest form

**Files:**
- Create: `extension/src/guests/guestRules.ts`
- Create: `extension/vitest.config.ts`
- Create test: `extension/tests/guestRules.test.ts`
- Modify: `extension/package.json` (devDependency `vitest`, script `"test": "vitest run"`), `extension/src/components/GuestForm.vue`, `extension/src/views/GuestCreateView.vue`, `extension/src/views/GuestEditView.vue`

**Interfaces** (`guestRules.ts`):

```ts
export function vlanField(settings: Settings): { visible: boolean; required: boolean };
// visible = settings.allowedVlans.length > 0; required = visible && settings.vlanRequired
export function allowedSpecialChars(settings: Settings): string;
// characters of settings.specialChars (default SYMBOLS) that are in ct-radius' SYMBOLS, in order
export function passwordProblems(password: string, settings: Settings): string[];
// codes: "too-short" | "no-digit" | "no-special" | "invalid-chars:<chars>" (uses isAllowedString/getInvalidChars)
export function toLocalInput(date: Date): string;   // "YYYY-MM-DDTHH:mm" in local time
export function fromLocalInput(value: string): Date; // parses as local time
export function generateUsername(minLength: number, random?: (n: number) => number): string;
export function generatePassword(minLength: number, specialChars: string, random?: (n: number) => number): string;
// default random uses crypto.getRandomValues; outputs only allowed characters; password contains ≥1 digit, ≥1 special
export function toSavedGuest(form: GuestFormValue): GuestRecord;
// omits assignedVlan when null/undefined; never writes null
```

- Import `SYMBOLS`, `isAllowedString` and `getInvalidChars` from `@/../../typescript/src/types/isAllowedString` (the existing import path).
- `GuestForm.vue`:
  - uses `vlanField` for `v-if` and the `rules.required` on the VLAN select;
  - uses `passwordProblems` for the password rules, with a message listing the allowed special characters and naming the invalid ones;
  - uses `toLocalInput`/`fromLocalInput` for both date fields.
- The create view uses the generators and `toSavedGuest`; the edit view uses `toSavedGuest`.

- [ ] **Step 1: Write the failing tests**

- `vlan field hidden without VLANs, optional or required per vlanRequired`.
- `custom special characters are limited to ct-radius' set` (settings `specialChars: "!#?"` → `"!?"`).
- `password with umlaut or space is invalid and names the characters`.
- `local time round-trip`: for `new Date(2026, 5, 1, 9, 30)` → `"2026-06-01T09:30"` → same instant.
- `local time round-trip across DST`: the same for `2026-03-29T02:30` and `2026-10-25T02:30` in a `TZ=Europe/Berlin` run. Set `process.env.TZ` in `vitest.config.ts` (`test.env`).
- `generated passwords only use allowed characters and contain a digit and a special` (1000 runs with the real crypto).
- `generator is deterministic with an injected random`.
- `saved guest without VLAN has no assignedVlan key`.

- [ ] **Step 2: Run to verify failure**

Run: `cd extension && npm install -D vitest && npx vitest run`
Expected: FAIL, the module doesn't exist.

- [ ] **Step 3: Implement**

Write `guestRules.ts`, then wire it into the three Vue files.

- [ ] **Step 4: Verify**

Run: `cd extension && npx vitest run && npm run build`
Expected: tests PASS and the build succeeds. Don't run `deploy`.

- [ ] **Step 5: Commit**

Message: `extension: VLAN field per settings, ct-radius password charset, local times, secure generators`.

---

### Task 5: Docs

**Files:**
- Modify: `docs/ct-guests.md`

- [ ] **Step 1: Update**

Document:
- `allowedVlans` empty = no VLAN allowed (fix the wrong "if non-empty" sentence);
- the startup error;
- VLAN 0 is valid;
- `null` is treated as no VLAN;
- the refresh warnings for guests the rules would reject;
- faulty guest records are skipped and logged, and the refresh fails only when none is usable;
- the extension form only offers and requires a VLAN per its settings, and only accepts ct-radius' password characters;
- both places of the VLAN settings must match, with the warning that tells the admin when they don't.

- [ ] **Step 2: Verify**

Run: `grep -n "non-empty\|non‑empty" docs/ct-guests.md`
Expected: no hit that says an empty list means "no restriction".

- [ ] **Step 3: Commit**

Message: `Docs: guest VLAN rules, skipped records, form checks`.
