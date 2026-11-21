# Frontend Rework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The ct-radius extension in ct-pass-store's look (from `ct-extension-utils`), with ChurchTools/KV access
through `ct-utils`, two role groups (admins, WiFi managers), admin settings pages, a setup/migration wizard, and new
guest features (permanent access, print slip with info text, share as text); plus the server change for permanent
guests.

**Architecture:** The extension is rebuilt on the pattern of `ct-pass-store/extension`: injected `Services`
(ChurchTools API, KV store, language), a pure app-state function that picks what to draw, pages built from
`ct-extension-utils` components, texts from per-project `vue-i18n` files. Rights are data (`src/setup/rights.ts`); the
wizard, the rights check and repair read that table. The server change is isolated in `typescript/` and ships first.

**Tech Stack:** Vue 3.5, vue-router, vue-i18n 11, zod 4 (already used; the guest schema is shared with the server),
`ct-extension-utils#v0.1.0`, `ct-utils#v0.1.0`, `@churchtools/churchtools-client` ≥ 1.7.1, `@mdi/js`, Vite, Vitest +
jsdom + `@vue/test-utils`, Playwright, ESLint + `vue-tsc`. Server: TypeScript, zod, vitest.

**Spec:** `docs/superpowers/specs/2026-11-21-frontend-rework-design.md`

## Global Constraints

- Branch `feature/frontend-rework`. Never merge, never push.
- **ct-pass-store is read only** (copy code from it, never write into it). Copied files get a one-line header comment
  `Adapted from ct-pass-store <path>`.
- Libraries pinned exactly: `"ct-extension-utils": "github:lub90/ct-extension-utils#v0.1.0"`,
  `"ct-utils": "github:lub90/ct-utils#v0.1.0"`. Vite: `optimizeDeps: { exclude: ['ct-extension-utils'] }`. Vitest:
  `server: { deps: { inline: ['ct-extension-utils'] } }`. Theme imported once: `import 'ct-extension-utils/theme.css'`;
  the app root has class `ceu`.
- Missing library pieces are added upstream (new tag, then bump the pin). If that is needed, stop and report: it is a
  change in another repo.
- Module key `ctradius`, base path `/ccm/ctradius/`. Categories (exact names = shorty): `settings`, `access`,
  `guests`.
- Texts only in `extension/src/i18n/de.ts` and `en.ts`, informal "du". German wording from the spec/mockups is
  binding where the spec quotes it.
- No Vuetify, `vite-plugin-vuetify`, `@fontsource/roboto`, `@mdi/font` after Task 2.
- No live calls except the contract run of Task 15, against the "jeremia" instance only, credentials read from
  ct-pass-store's `backend/phpunit.xml` as `typescript/scripts/contract.sh` does; never printed or written.
- Server version `1.1.0` (`typescript/package.json`); extension version `1.0.0` (`extension/package.json`).
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Tests stay in `extension/tests/` (mirroring `src/`), timezone `Europe/Berlin` (existing `vitest.config.ts` env).

## Review Focus

1. **A stored guest value that fails the schema** (hand-edited, old format): the list shows it as a "faulty entry"
   card with its value ID and a delete button; the page never crashes. → test in Task 7.
2. **Two admins save the same settings page**: the second save is refused with the conflict text, nothing is
   overwritten, the form keeps the entered values. → test in Task 10.
3. **Year boundaries and the current year**: a guest ending 01.01. next year shows the year; "now" is injected
   (`Services.now`), never `new Date()` inside formatting. → test in Task 4.
4. **Share cancelled or unavailable**: `navigator.share` rejecting with `AbortError` shows nothing; no `share` and no
   `clipboard` (plain http) shows the text in a selectable box. → test in Task 9.
5. **Valid-to before valid-from, or editing an expired guest**: the form refuses `to <= from` with a field error;
   editing an expired guest is allowed (to extend it). → test in Task 8.

---

## File structure (extension)

```
extension/src/
  config.ts                 EXTENSION_KEY, BASE_PATH, APP_VERSION
  main.ts, App.vue, router.ts
  i18n/ index.ts language.ts de.ts en.ts
  app/ services.ts app-state.ts useAppState.ts
  model/ schemas.ts
  store/ repository.ts
  guests/ guestRules.ts status.ts slip.ts share.ts
          GuestListView.vue GuestFormView.vue GuestResultView.vue GuestSlip.vue PrintShareBar.vue
  settings/ SettingsView.vue GuestSettingsView.vue VlanSettingsView.vue SlipSettingsView.vue AccessView.vue
            SettingsFormPage.vue useSettingsForm.ts
  setup/ rights.ts role.ts check-rights.ts repair.ts facts.ts plan.ts session.ts group-change.ts
         provision/ retry.ts operator.ts categories.ts groups.ts api-user.ts finish.ts
         SetupView.vue pages/ RequirementsPage.vue CategoriesPage.vue GroupPage.vue ApiUserPage.vue
                              InitialSettingsPage.vue DonePage.vue
  views/ AboutView.vue StateView.vue NotFoundView.vue
  dev/ demo-data.ts services.ts
```

Removed: `components/`, `layouts/`, `views/Guest*.vue`, `ct-extension-utils/`, `ct-utils/`, `utils/ct-types.d.ts`,
`utils/kv-store.ts`, `types/SettingsSchema.ts`, `GuestsSchema.json`, `settingsSchema.json`, `constants.ts`,
`tests/views/*`.

---

### Task 1: Server accepts permanent guests (`valid.to = null`)

**Files:**
- Modify: `typescript/src/core/modules/ct-guests/GuestUser.ts`, `CtGuestsModule.ts:139,171`,
  `loadGuestsSnapshot.ts:55-57,132`, `typescript/package.json` (version `1.1.0`), `docs/ct-guests.md`
- Test: `typescript/tests/core/modules/ct-guests/GuestUser.test.ts`, `loadGuestsSnapshot.test.ts`,
  `CtGuestsModule/CtGuestsModule.authorize.test.ts`

**Interfaces:**
- Produces: `GuestUser['valid'] = { from: Date; to: Date | null }` (the extension imports `GuestUserSchema` from here).

- [ ] **Step 1: Failing tests**
  - `GuestUser.test.ts`: `"accepts valid.to null as permanent"` → `parse({...valid, valid:{from:'2026-01-01T00:00:00Z', to:null}}).valid.to === null`;
    `"rejects a missing valid.to"` → `safeParse({..., valid:{from:...}}).success === false`;
    `"still coerces an ISO string"`.
  - `CtGuestsModule.authorize.test.ts`: `"permanent guest is accepted after valid.from"`, `"permanent guest is rejected before valid.from"`.
  - `loadGuestsSnapshot.test.ts`: `"keeps permanent guests"`; `"warns about VLAN rules of a permanent guest without throwing"`.
- [ ] **Step 2:** `cd typescript && npx vitest run tests/core/modules/ct-guests` → the new tests FAIL.
- [ ] **Step 3: Implement.** `valid.to: z.union([z.null(), z.coerce.date()])` (null checked before coercion, so it
  never becomes 1970). `isWithinValidityPeriod(from: Date, to: Date | null)`: `to === null` means no end.
  `loadGuestsSnapshot` filter and `warnAboutVlanRules` skip the end check for `null`.
- [ ] **Step 4:** Same command → PASS; then `npx vitest run` (whole server suite) → PASS, `npx tsc --noEmit` → no errors.
- [ ] **Step 5: Docs.** `docs/ct-guests.md`: section "Permanent access" (no end date, stays until deleted, only for
  devices without a ChurchTools person) and a rollout note: "Update the ct-radius server to 1.1.0 before creating
  permanent guests. An older server reads them as expired since 1970 and rejects them without a log entry."
- [ ] **Step 6: Commit** `Server: permanent guests (valid.to null), version 1.1.0`.

### Task 2: Extension foundation: dependencies, config, i18n, services, empty frame

**Files:**
- Modify: `extension/package.json`, `vite.config.ts`, `vitest.config.ts`, `index.html`, `tsconfig.json`, `src/main.ts`,
  `src/App.vue`, `src/router.ts`
- Create: `extension/eslint.config.js`, `src/config.ts`, `src/i18n/{index,language,de,en}.ts`, `src/app/services.ts`,
  `src/views/{NotFoundView,AboutView}.vue`
- Delete: everything listed under "Removed" above.
- Test: `extension/tests/i18n/language.test.ts`, `tests/i18n/keys.test.ts`, `tests/app/frame.test.ts`

**Interfaces:**
- Produces:
  - `config.ts`: `EXTENSION_KEY = 'ctradius'`, `BASE_PATH = '/ccm/ctradius/'`, `APP_VERSION: string` (from `__APP_VERSION__`).
  - `i18n`: `pickLanguage(preferred: readonly string[]): 'de' | 'en'`, `createAppI18n(lang)`. Fallback `en`.
  - `app/services.ts`:
    ```ts
    export interface Services {
        ct: CtApi;                 // ct-utils createCtApi(client, EXTENSION_KEY)
        store: RadiusStore;        // Task 3
        language: Language;
        now?: () => Date;          // default () => new Date()
        ctBaseUrl?: string;        // links "In ChurchTools öffnen"
        share?: ShareEnv;          // Task 9; default from navigator
        print?: () => void;        // default window.print
    }
    export const SERVICES_KEY: InjectionKey<Services>;
    export function provideServices(s: Services, app?: App): void;
    export function useServices(): Services;
    export function createServices(language: Language): Services;
    ```
    (`RadiusStore`/`ShareEnv` are declared as type-only imports; until Tasks 3/9 exist, declare them as `unknown` in a
    `// replaced in Task 3/9` line.)

- [ ] **Step 1: Dependencies.** Remove `vuetify`, `vite-plugin-vuetify`, `@fontsource/roboto`, `@mdi/font`. Add
  `ct-extension-utils`, `ct-utils` (pins above), `vue-i18n@^11`, `@mdi/js@^7.4`, `@churchtools/churchtools-client@^1.7.3`
  (dependency), dev: `vue-tsc`, `eslint`, `eslint-plugin-vue`, `@vue/eslint-config-typescript`, `typescript-eslint`,
  `@playwright/test`. Scripts as ct-pass-store: `lint`, `typecheck`, `test`, `test:browser`, `docs:screenshots`,
  `check` (= lint + typecheck + test + build). Version `1.0.0`. `npm install` succeeds.
- [ ] **Step 2: Failing tests.** `language.test.ts`: `pickLanguage(['de-AT'])==='de'`, `(['fr','en-GB'])==='en'`,
  `([])==='en'`. `keys.test.ts`: `de` and `en` have the same key set (deep). `frame.test.ts`: mounting `App` with
  fake services renders an element with class `ceu` and a nav with "WLAN-Gäste", "Über" (German).
- [ ] **Step 3: Implement.** Copy/adapt ct-pass-store's `i18n/index.ts`, `language.ts`, `vite.config.ts` (base
  `BASE_PATH`, `__APP_VERSION__`, production-only build, `optimizeDeps.exclude`), `vitest.config.ts` (one jsdom
  project, `env: { TZ: 'Europe/Berlin' }`, `server.deps.inline`), `eslint.config.js`. `App.vue`: `PageFrame` with
  nav items (`/guests` "WLAN-Gäste" icon `people`, `/settings` "Einstellungen" icon `settings`, `/about` "Über" icon
  `info`, bottom), `ConfirmDialog` once, wrapped in `<div class="ceu">`. Router: `/` → redirect `/guests`; `/about`;
  catch-all `NotFoundView`. Delete the old files.
- [ ] **Step 4:** `npm test` → PASS; `npm run typecheck`, `npm run lint`, `npm run build` → clean;
  `grep -r vuetify src package.json` → nothing.
- [ ] **Step 5: Commit** `Extension: foundation on ct-extension-utils and ct-utils, i18n, Vuetify removed`.

### Task 3: Data model and store

**Files:**
- Create: `src/model/schemas.ts`, `src/store/repository.ts`
- Modify: `src/guests/guestRules.ts` (types from `schemas.ts`, `valid.to: Date | null`)
- Test: `tests/model/schemas.test.ts`, `tests/store/repository.test.ts`, existing `tests/guestRules.test.ts`

**Interfaces:**
- Produces (`model/schemas.ts`, zod):
  ```ts
  export const SCHEMA_VERSION = 1;
  export const LegacySettingsSchema;   // today's fields: allowedVlans {id,name}[], defaultVlan, vlanRequired,
                                       // passwordLength>=1, usernameLength>=1, usernamePrefix, guestSSID, specialChars?
  export const SettingsSchema;         // Legacy + schema: 1, revision: int>=0,
                                       // slip: { heading?: string; subline?: string; infoText?: string } (default {})
  export const AccessSchema;           // { schema: 1, revision, groups: { admins: {groupId}, guestManagers: {groupId} },
                                       //   apiUser?: { personId } }   (ids positive integers)
  export type LegacySettings, Settings, Access;
  export { GuestUserSchema, type GuestUser } from '../../../typescript/src/core/modules/ct-guests/GuestUser';
  ```
- Produces (`store/repository.ts`):
  ```ts
  export type Read<T> =
    | { state: 'missing' }
    | { state: 'legacy'; value: LegacySettings; valueId: number }      // settings only: valid old value, no schema
    | { state: 'invalid'; issues: string[]; valueId: number }
    | { state: 'newer'; schema: number }
    | { state: 'duplicates'; valueIds: number[] }
    | { state: 'ok'; value: T; valueId: number };
  export interface GuestEntry { valueId: number; guest: GuestUser | null; issues?: string[]; raw: string }
  export class ConflictError extends Error {}      // stored revision ≠ expected
  export class RadiusStore {
    constructor(kv: KvBackend);
    readSettings(): Promise<Read<Settings>>;
    readAccess(): Promise<Read<Access>>;
    saveSettings(value: Omit<Settings,'schema'|'revision'>, expectedRevision: number | null): Promise<Settings>;
    saveAccess(value: Omit<Access,'schema'|'revision'>, expectedRevision: number | null): Promise<Access>;
    listGuests(): Promise<GuestEntry[]>;
    createGuest(g: GuestUser): Promise<GuestEntry>;
    updateGuest(valueId: number, g: GuestUser): Promise<GuestEntry>;
    deleteGuest(valueId: number): Promise<void>;
  }
  ```
  Save rules: `expectedRevision === null` means "create, or overwrite a legacy value"; otherwise the stored value must
  be `ok` with that revision, else `ConflictError`. New revision = old + 1. Saving never touches a category with
  `duplicates`/`newer` (throws). Guests are written with `valid.from/to` as ISO strings or `to: null`.

- [ ] **Step 1: Failing tests** with `MemoryKv` from `ct-utils`: `readSettings` → `legacy` for today's value
  (copy a real one from `tests/guestRules.test.ts` fixtures), `ok` with `schema:1`, `newer` with `schema:2`,
  `duplicates` with two values; `saveSettings` increments revision and throws `ConflictError` on a stale one;
  `listGuests` returns `guest:null` + `issues` for `{"username":""}` and for non-JSON; round-trip of a permanent guest.
- [ ] **Step 2:** `npx vitest run tests/model tests/store` → FAIL.
- [ ] **Step 3:** Implement. Adapt `guestRules.ts` (`GuestFormValue.valid.to: Date | null`, `toRecord` writes `null`).
- [ ] **Step 4:** `npm test` → PASS, `npm run typecheck` → clean.
- [ ] **Step 5: Commit** `Extension: settings, access and guest model with revisioned store`.

### Task 4: Guest status and date formatting

**Files:** Create `src/guests/status.ts`; Test `tests/guests/status.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type GuestFilter = 'valid' | 'current' | 'expired' | 'permanent' | 'all';
  export type GuestStatus =
    | { kind: 'active'; to: Date }            // from <= now < to
    | { kind: 'upcoming'; from: Date; to: Date | null }
    | { kind: 'expired'; to: Date }
    | { kind: 'permanent'; from: Date; started: boolean };
  export function guestStatus(g: GuestUser, now: Date): GuestStatus;
  export function formatWhen(d: Date, now: Date, locale: 'de' | 'en'): string; // "18.11., 22:00" / "31.03.2027, 23:59"
  export function statusLabel(s: GuestStatus, now: Date, t: (k: string, p?: object) => string, locale): string;
  export function matchesFilter(g: GuestUser, f: GuestFilter, now: Date): boolean;
  ```
- [ ] **Step 1: Failing tests** (now = 2026-11-16T10:00 Europe/Berlin): `formatWhen(2026-11-18T22:00)` →
  `"18.11., 22:00"`; `formatWhen(2027-03-31T23:59)` → `"31.03.2027, 23:59"`; `formatWhen(2025-11-10T18:00)` →
  `"10.11.2025, 18:00"`; labels exactly `"Aktiv bis 18.11., 22:00"`, `"Ab 20.12., 09:00 · bis 05.01.2027, 17:00"`,
  `"Abgelaufen am 10.11.2025, 18:00"`, `"Dauerzugang · seit 01.03.2025"`, upcoming permanent
  `"Dauerzugang · ab 20.12., 09:00"`; filters: permanent started is in `valid`, `current`, `permanent`; permanent
  not started is in `valid`, `permanent`, not `current`; expired only in `expired`, `all`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement (`Intl.DateTimeFormat`, year only when `≠ now`'s year).
  **Step 4:** run → PASS. **Step 5: Commit** `Extension: guest status and date labels`.

### Task 5: Rights table and role

**Files:** Create `src/setup/rights.ts`, `src/setup/role.ts`, `src/setup/provision/operator.ts` (adapted from
ct-pass-store); Test `tests/setup/rights.test.ts`, `tests/setup/role.test.ts`

**Interfaces:**
- Produces (`rights.ts`, same shape as ct-pass-store's):
  ```ts
  export type CategoryName = 'settings' | 'access' | 'guests';
  export type RightHolder = 'admins' | 'guestManagers' | 'apiUser' | 'operator';
  export type RightTarget = CategoryName[] | 'managersGroup' | null;
  export interface RightRow { id: string; holder: RightHolder; module: string; key: string; on: RightTarget }
  export const RIGHTS: readonly RightRow[];
  export interface RightIds { catalog: PermissionCatalog; categories: Record<CategoryName, number>; managersGroupId?: number }
  export function rowsFor(h: RightHolder): RightRow[];
  export function changesFor(h: 'admins'|'guestManagers', t: {kind:'group'; roleIds:number[]}, ids: RightIds): PermissionChange[];
  export function changesFor(h: 'apiUser', t: {kind:'person'; personId:number}, ids: RightIds): PermissionChange[];
  ```
  Rows exactly as spec §5 (admins A1–A4, managers M1–M3, apiUser R1, operator O1); all `operation: 'save'`.
- Produces (`role.ts`): `export type Role = 'admin' | 'manager' | 'none'`;
  `roleOf(p: Permissions, ids: { settings: number; guests: number }): Role` (admin = `edit custom data` contains
  settings id; else manager = `create custom data` contains guests id; else none; `view: false` → none).
- Produces (`operator.ts`): `isOperator(p: Permissions, origins)` as ct-pass-store's `operatorStatus`.
- [ ] **Step 1: Failing tests:** `changesFor('guestManagers', …)` contains `ctradius:create custom data` with
  `dataId=[guestsId]` and **no** right on `access`; `changesFor('apiUser', …)` has only view rights on settings and
  guests; admins get `churchgroup:view group` with `dataId=[managersGroupId]`; missing catalog key throws before any
  change is returned; `roleOf` cases for admin, manager, none, view false.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `Extension: rights table and role`.

### Task 6: App state, frame by role, routing

**Files:** Create `src/app/app-state.ts`, `src/app/useAppState.ts`, `src/views/StateView.vue`; Modify `App.vue`,
`router.ts`; Test `tests/app/app-state.test.ts`, `tests/app/App.test.ts`

**Interfaces:**
- Consumes: `RadiusStore.readSettings/readAccess` (Task 3), `roleOf`, `isOperator` (Task 5).
- Produces:
  ```ts
  export type AppState = 'loading' | 'anonymous' | 'ct-error' | 'no-access' | 'newer-schema' | 'duplicates'
                       | 'setup-needed' | 'admin' | 'manager';
  export interface AppStateInputs { loading: boolean; anonymous: boolean; ctFailed: boolean;
    settings: Read<Settings>['state'] | null; role: Role; operator: boolean }
  export function appState(i: AppStateInputs): AppState;
  export type RouteRequirement = 'admin' | 'operator';
  export function routeView(s: AppState, path: string, requires?: RouteRequirement, operator?: boolean): 'page' | 'missing-rights' | 'state';
  export function navFor(s: AppState): string[];  // admin: /guests,/settings,/about; manager: /guests,/about
  ```
  Order: loading → anonymous → ct-failed → `newer` → `duplicates` → settings not `ok` (missing/legacy/invalid) →
  `setup-needed` → role none → `no-access` → admin/manager. `setup-needed`: operator sees `SetupView` on any path,
  everyone else a waiting text "Die Erweiterung wird gerade eingerichtet. Bitte wende dich an deine
  ChurchTools-Administration." (spec §8.5).
- Routes: `/guests`, `/guests/new`, `/guests/:id/edit`, `/guests/:id/done`, `/settings` + `/settings/{guests,vlans,slip,access}` (`requires: 'admin'`), `/settings/setup` (`requires: 'operator'`), `/about`.
- [ ] **Step 1: Failing tests:** table test for `appState` (each row of the order above, including "legacy settings +
  admin rights → setup-needed"); `App.test.ts`: manager sees no "Einstellungen" nav and gets the missing-rights
  banner on `/settings`; non-operator in `setup-needed` sees the waiting text.
- [ ] **Step 2:** FAIL. **Step 3:** implement (adapt ct-pass-store `app-state.ts`/`useAppState.ts`, without backend
  rows). **Step 4:** PASS. **Step 5: Commit** `Extension: app state and frame by role`.

### Task 7: Guest list

**Files:** Create `src/guests/GuestListView.vue`; Test `tests/guests/GuestListView.test.ts`

**Interfaces:** Consumes `RadiusStore.listGuests/deleteGuest`, `guestStatus/statusLabel/matchesFilter`, `useConfirm`,
`Services.now`; Produces route component for `/guests`; emits navigation to `/guests/new`, `/guests/:id/edit`; uses
`PrintShareBar` (Task 9) per card — until Task 9, cards show Bearbeiten/Löschen only.

- [ ] **Step 1: Failing tests:** default filter "Gültig"; pill texts from Task 4; permanent pill has class for the
  orange variant (`Pill` `kind="warning"`); second line "VLAN <name> (<id>) · „<note>“" without the period;
  **a faulty entry** (`guest: null`) renders a card "Fehlerhafter Eintrag (ID 17)" with Löschen and no crash;
  delete asks `useConfirm` and calls `deleteGuest` only on confirm; footer note "Ein gelöschter Gast kann sich noch
  bis zu 30 Minuten verbinden."; button "+ Gast anlegen".
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `Extension: guest list`.

### Task 8: Create/edit guest with permanent access, result page

**Files:** Create `src/guests/GuestFormView.vue`, `src/guests/GuestResultView.vue`; Test
`tests/guests/GuestFormView.test.ts`, port the cases of the deleted `tests/views/GuestForm.test.ts` and
`GuestEditView.test.ts` that still apply (VLAN field rules, generated username/password, prefix handling)

**Interfaces:** Consumes `guestRules.ts` (unchanged rules), `RadiusStore.createGuest/updateGuest/listGuests`,
settings from app state. Produces routes `/guests/new`, `/guests/:id/edit`, `/guests/:id/done`.

- [ ] **Step 1: Failing tests:**
  - Checking "Dauerzugang ohne Enddatum" disables "Gültig bis" (shows "kein Ende"), shows the warning banner (text
    from spec §8.2) with the checkbox "Ich habe das verstanden und kümmere mich darum, den Zugang zu löschen, wenn er
    nicht mehr gebraucht wird."; "Gast anlegen" is disabled until it is checked; the note becomes required.
  - Hint under the checkbox: "Braucht den ct-radius-Server ab Version 1.1.0".
  - Editing a stored permanent guest shows the banner but no confirm checkbox; switching a fixed guest to permanent
    requires it.
  - `to <= from` → field error "Das Ende muss nach dem Beginn liegen."; an expired guest can be edited and saved.
  - After create, router goes to `/guests/<valueId>/done`; that page shows SSID/username/password and the
    `PrintShareBar` (Task 9; until then a placeholder slot).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `Extension: guest form with permanent access`.

### Task 9: Slip, print and share

**Files:** Create `src/guests/slip.ts`, `src/guests/share.ts`, `src/guests/GuestSlip.vue`,
`src/guests/PrintShareBar.vue`; Modify `GuestListView.vue`, `GuestResultView.vue`; Test `tests/guests/slip.test.ts`,
`tests/guests/share.test.ts`, `tests/guests/PrintShareBar.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface SlipContent { heading: string; subline?: string; ssid: string; username: string; password: string;
                                 validity: string; infoText?: string; note?: string }
  export function slipContent(g: GuestUser, s: Settings, o: { withNote: boolean; now: Date; locale; t }): SlipContent;
  export function shareText(c: SlipContent): string;
  export interface ShareEnv { share?: (d: { text: string }) => Promise<void>; writeText?: (t: string) => Promise<void> }
  export function shareGuest(text: string, env: ShareEnv): Promise<'shared' | 'copied' | 'cancelled' | 'manual'>;
  ```
- `validity`: "16.11.2026, 08:00 bis 18.11.2026, 22:00" (always with year on the slip) or "unbegrenzt (ab …)".
- `shareText` exact layout:
  ```
  *<heading>*
  <subline>

  Netzwerk: <ssid>
  Benutzername: <username>
  Passwort: <password>
  Gültig: <validity>

  <infoText>
  Notiz: <note>
  ```
  (lines/blocks for missing optional parts are left out, no double blank lines).
- `PrintShareBar` props `{ guest: GuestUser }`: buttons "Zettel drucken", "Teilen", "Text kopieren"; checkbox
  (`Toggle`) "Notiz mitdrucken / mitschicken", **off by default**, hidden when the guest has no note. Printing renders
  `GuestSlip` into a print-only container (`@media print` shows only it) and calls `Services.print()`; no popup.
- [ ] **Step 1: Failing tests:** `slipContent` defaults heading "WLAN-Zugang für Gäste" when `slip.heading` is unset;
  no `infoText` when empty/whitespace; note only with `withNote`; `shareText` matches the layout above for a full and
  a minimal guest; `shareGuest`: share resolves → `'shared'`; share rejects `AbortError` → `'cancelled'`; no share,
  clipboard ok → `'copied'`; neither → `'manual'` and the bar shows the text in a read-only textarea; slip has no
  VLAN; no element links to `wa.me` or `whatsapp`.
- [ ] **Step 2:** FAIL. **Step 3:** implement; add the bar to each list card and the result page.
  **Step 4:** PASS. **Step 5: Commit** `Extension: print slip and share as text`.

### Task 10: Settings pages (Gäste, VLANs, Zettel & Teilen)

**Files:** Create `src/settings/{SettingsView,GuestSettingsView,VlanSettingsView,SlipSettingsView,SettingsFormPage}.vue`,
`src/settings/useSettingsForm.ts` (adapted from ct-pass-store); Test `tests/settings/*.test.ts`

**Interfaces:**
- `useSettingsForm<K extends keyof Settings>(fields: K[])` → `{ form, errors, save(), saving, conflict }`; loads
  `readSettings`, saves with `expectedRevision` = loaded revision, maps `ConflictError` to `conflict = true`.
- [ ] **Step 1: Failing tests:** overview shows five cards (Gäste, VLANs, Zettel & Teilen, Zugriff, Einrichtung; the
  last only for the operator); Zettel & Teilen edits `guestSSID`, `slip.heading`, `slip.subline`, `slip.infoText`
  (multi-line textarea, newlines preserved through save/read); VLANs page shows the reminder that ct-radius'
  `config.json` must match; **conflict**: a second save with a stale revision shows "Jemand hat die Einstellungen
  inzwischen geändert. Lade die Seite neu …", keeps the form values, writes nothing; validation messages for
  lengths < 1, empty prefix/SSID, `defaultVlan` not in `allowedVlans`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `Extension: admin settings pages`.

### Task 11: Rights check, repair and single revoke

**Files:** Create `src/setup/check-rights.ts`, `src/setup/repair.ts`; Test `tests/setup/check-rights.test.ts`,
`tests/setup/repair.test.ts`

**Interfaces:**
- Consumes `RIGHTS`, `RightIds`, `changesFor` (Task 5); `CtApi.domainPermissions`, `groupRoles`, `permissionHolders`,
  `applyPermissions`, `groupDetails` (ct-utils).
- Produces:
  ```ts
  export interface RightsFinding {
    kind: 'ok' | 'missing' | 'extra' | 'unknown' | 'group-missing';
    holder: 'admins' | 'guestManagers' | 'apiUser' | { personId?: number; groupId?: number; roleId?: number; name: string };
    right: string;                 // "module:key"
    category?: CategoryName;
    revoke?: PermissionChange;     // only for 'extra': operation 'delete' with exactly that selection
  }
  export interface RightsInput { /* group roles with their DomainRight[], api user rights, holders per right */ }
  export function checkRights(i: RightsInput): RightsFinding[];               // pure
  export function loadRightsInput(ct: CtApi, ids: RightIds, access: Access): Promise<RightsInput>;
  export function repairChanges(f: RightsFinding[], ids: RightIds, access: Access): PermissionChange[]; // only 'save'
  export function revokeOne(ct: CtApi, f: RightsFinding): Promise<void>;     // applies f.revoke
  ```
  "Extra" = a holder of a ctradius category write/`view custom data` on `access` right who is none of the three table
  holders and not an operator (spec §8.6).
- [ ] **Step 1: Failing tests:** all granted → only `ok`; a missing manager right → one `missing`; a hand-granted
  `edit custom data` on settings for another group → one `extra` with a `delete` change for exactly that dataId;
  `repairChanges` never contains `delete`/`replace`; deleted managers group → `group-missing`; a read failure → `unknown`
  (never `ok`).
- [ ] **Step 2:** FAIL. **Step 3:** implement (adapt ct-pass-store `check-rights.ts`; drop its backend rules).
  **Step 4:** PASS. **Step 5: Commit** `Extension: rights check, grant-only repair, single revoke`.

### Task 12: Access page and group change

**Files:** Create `src/settings/AccessView.vue`, `src/setup/group-change.ts` (adapted from ct-pass-store); Test
`tests/settings/AccessView.test.ts`, `tests/setup/group-change.test.ts`

**Interfaces:**
- `changeGroup(ct, store, role: 'admins' | 'guestManagers', choice: GroupChoice, ids: RightIds): Promise<Access>`:
  grant the role's rows to the new group → `saveAccess` with the new ID → revoke the role's table rows from the old
  group (`delete`); never deletes a group. Each step is resumable (re-running after a failure does the remaining
  steps).
- [ ] **Step 1: Failing tests:** page shows two group cards "Admins" / "WLAN-Verwalter" (name, member count,
  "Mitglieder verwaltest du in ChurchTools.", link "In ChurchTools öffnen ↗" to `<ctBaseUrl>/groups/<id>`), the API
  user's name, the warning banner (spec §8.4); "Gruppe ändern", "Reparieren", "Recht entziehen" visible only for the
  operator; "Reparieren" sends only `save` changes; "Recht entziehen" asks `useConfirm` first; `changeGroup` order
  grant → save → revoke, and a failure after save leaves `access` on the new group and reports the remaining step.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Commit** `Extension: access page and group change`.

### Task 13: Setup and migration wizard

**Files:** Create `src/setup/{facts,plan,session}.ts`, `src/setup/provision/{retry,categories,groups,api-user,finish}.ts`,
`src/setup/SetupView.vue`, `src/setup/pages/*.vue`; Test `tests/setup/plan.test.ts`, `tests/setup/provision/*.test.ts`,
`tests/setup/SetupView.test.ts`

**Interfaces:**
- `StepId = 'requirements' | 'categories' | 'admins' | 'managers' | 'apiUser' | 'settings' | 'done'`
  (German titles: Voraussetzungen, Kategorien, Admin-Gruppe, WLAN-Verwalter-Gruppe, ct-radius-API-Nutzer,
  Gäste & VLANs & Zettel, Fertig; "Schritt n von 7: <Titel>").
- `SetupFacts { operator: OperatorStatus; categories: Record<CategoryName, boolean>; access: Access | null;
  existingGroupIds: number[]; apiUserExists: boolean; settings: Read<Settings>['state'] }`;
  `loadFacts(ct, store): Promise<SetupFacts>`; `nextStep(facts, session): StepId` (pure; ChurchTools wins over the
  session).
- `ensureCategories(ct, moduleId)`: creates only missing ones (names = shorty), never touches values.
- `ensureGroup(ct, choice, members)` and `withRightsRetry` copied from ct-pass-store.
- `suggestGroups(ct, ids, role): Promise<CtGroup[]>`: groups whose roles hold `edit custom data` on settings (admins)
  / `create custom data` on guests (managers), via `permissionHolders`.
- **Write order** (spec §8.5, resolves its step-7 wording): `access` is saved as soon as both groups exist (after step
  4) and updated with `apiUser` after step 5; step 7 grants all table rows (`changesFor` for both groups and the API
  user, `save` only), runs `checkRights`, then saves `settings` with `schema: 1` **last** (`expectedRevision: null`
  overwrites the legacy value). Nothing is revoked by the wizard.
- Step 5 uses `PersonPicker` (`ct.searchPersons`); step 6 prefills from a `legacy` settings value; guests are never read or written by the wizard.
- [ ] **Step 1: Failing tests:** `nextStep` table (fresh instance → requirements…; legacy install with categories →
  admins; access with both groups → apiUser; everything but `settings ok` → settings/done); migration test with
  `createFakeChurchTools` seeded with today's legacy settings and 3 guests: after the wizard the guests are byte-for-byte
  unchanged, `settings` has `schema:1` and the old field values, `access` has both groups; a hand-granted group is
  offered in step 3; the wizard never sends `delete`/`replace`; a 403 right after creating a group is retried.
- [ ] **Step 2:** FAIL. **Step 3:** implement (adapt ct-pass-store `setup/` without backend, key, OAuth, service-user
  creation). **Step 4:** PASS. **Step 5: Commit** `Extension: setup and migration wizard`.

### Task 14: Demo mode and screenshots

**Files:** Create `src/dev/demo-data.ts`, `src/dev/services.ts`, `e2e/{demo.ts,guests.spec.ts,settings.spec.ts,setup.spec.ts,docs-screenshots.spec.ts}`,
`playwright.config.ts`; Modify `src/main.ts`

**Interfaces:** `startDemo(language): Services` with `createFakeChurchTools` from `ct-utils/fake` seeded with demo
groups ("WLAN-Admins", "WLAN-Verwalter"), guests matching the mockups (`gast-k7m2p`, `gast-q3x9a`, `gast-semester`,
`gast-beamer-saal`, one expired), and `?role=admin|manager|operator-setup` to pick the state. Demo only when
`import.meta.env.DEV && MODE !== 'real'` (literal condition, as ct-pass-store).

- [ ] **Step 1:** e2e specs: list → create permanent guest → result → share fallback text visible; manager has no
  settings nav; operator walks the wizard to "Fertig"; phone width has no horizontal scroll.
- [ ] **Step 2:** `npm run test:browser` → FAIL, then implement demo, then PASS.
- [ ] **Step 3:** `npm run docs:screenshots` writes `extension/docs/images/*-{desktop,phone}.png`.
- [ ] **Step 4:** `npm run build` → `dist` contains no `dev/` code (`scripts/check-dist.mjs` extended with the string
  `FAKE_MARKER`).
- [ ] **Step 5: Commit** `Extension: demo mode, browser tests and screenshots`.

### Task 15: Contract run for the wizard's ChurchTools calls

**Files:** Create `extension/vitest.contract.config.ts`, `extension/tests/contract/setup.contract.test.ts`; Modify
`extension/package.json` (`test:contract`)

- [ ] **Step 1:** Contract test against jeremia (credentials as `typescript/scripts/contract.sh`): create the three
  categories if missing, create two temp groups (`tempLabel` from `ct-utils/testing`), grant the table rows, read them
  back with `checkRights` → all `ok`, grant one extra right and see it as `extra`, revoke it, delete the temp groups.
  Uses `eventuallyCt` for rights caching.
- [ ] **Step 2:** `npm run test:contract` → PASS (this is the only live run; report the output).
- [ ] **Step 3: Commit** `Extension: contract run for setup calls`.

### Task 16: Docs and final check

**Files:** Modify `docs/ct-guests.md` (setup section replaces "To be added": install extension, run the wizard, roles,
migration from earlier versions = breaking, server 1.1.0 first), `docs/setup.md` (API user rights now granted by the
wizard), `extension/README.md`, `README.md` (guests no longer "planned"); Create `extension/CHANGELOG.md` (1.0.0).

- [ ] **Step 1:** Write the docs; every rule quoted matches the code (role names, step names, rollout order).
- [ ] **Step 2:** `cd extension && npm run check` → clean; `cd typescript && npx vitest run && npx tsc --noEmit` → clean.
- [ ] **Step 3: Commit** `Docs: extension 1.0.0, setup wizard, roles, permanent access`.
