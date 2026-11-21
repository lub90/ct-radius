/**
 * Demo mode, the default of `npm run dev`: the app runs against the fake ChurchTools of ct-utils with invented data, so
 * development never touches a real instance. `?role=admin|manager|operator|operator-setup` picks the state; the state lives in
 * memory only (a reload starts over). `main.ts` selects this module only when `import.meta.env.DEV && MODE !== 'real'`;
 * a production build drops it (`scripts/check-dist.mjs` fails on `FAKE_MARKER`, which the fake carries).
 */
import { ChurchToolsKv } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/fake';
import { browserShareEnv, type Services } from '../app/services';
import { EXTENSION_KEY } from '../config';
import type { Language } from '../i18n';
import { RadiusStore } from '../store/repository';
import { DEMO_CT_URL, DEMO_ROLES, demoSeed, grantDemoGroupView, type DemoRole } from './demo-data';

export function roleFromSearch(search: string): DemoRole {
    const role = new URLSearchParams(search).get('role');
    return DEMO_ROLES.find((r) => r === role) ?? 'admin';
}

export async function startDemo(language: Language, search: string = location.search): Promise<Services> {
    const role = roleFromSearch(search);
    const ct = createFakeChurchTools(demoSeed(role, new Date()));
    if (role === 'operator') await grantDemoGroupView(ct);
    return { ct, store: new RadiusStore(new ChurchToolsKv(ct, EXTENSION_KEY)), language, ctBaseUrl: DEMO_CT_URL, share: browserShareEnv() };
}

