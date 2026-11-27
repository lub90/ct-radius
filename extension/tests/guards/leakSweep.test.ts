// Leak sweep guards of the extension (docs/security/leak-sweep.md). Each `it` runs the real code path (the real ct-utils
// client against a local HTTP server that fails) with invented sentinel secrets and checks every rendering of the result.
import { ChurchToolsKv, createCtApi } from 'ct-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createBrowserClient } from '@/app/safeClient';
import { RadiusStore } from '@/store/repository';
import { leaksIn, renderings, SENTINEL_CSRF, SENTINEL_PASSWORD, startTestCt, type Failure, type TestCt } from '../helpers/ctServer';

const open: TestCt[] = [];
afterEach(async () => {
    await Promise.all(open.splice(0).map((s) => s.close()));
});

async function storeAgainst(failure: Failure) {
    const server = await startTestCt(failure);
    open.push(server);
    const client = createBrowserClient({ baseUrl: server.baseUrl, timeoutMs: failure === 'hang' ? 300 : undefined });
    return new RadiusStore(new ChurchToolsKv(createCtApi(client, 'ctradius'), 'ctradius'));
}

const guest = {
    username: 'guest-abcdef',
    password: SENTINEL_PASSWORD,
    valid: { from: new Date('2026-11-01T09:00:00Z'), to: null },
};
const FAILURES: Failure[] = ['401', '403', '404', '500', 'drop', 'hang'];

async function error(run: () => Promise<unknown>): Promise<unknown> {
    try {
        await run();
    } catch (e) {
        return e;
    }
    throw new Error('the request was expected to fail');
}

describe('a failed ChurchTools write', () => {
    for (const failure of FAILURES) {
        it(`never carries the guest password or the CSRF token (${failure}, create and update)`, async () => {
            const store = await storeAgainst(failure);
            for (const run of [() => store.createGuest(guest), () => store.updateGuest(5, guest)]) {
                const e = await error(run);
                expect(e).toBeInstanceOf(Error);
                expect(leaksIn(renderings(e), [SENTINEL_PASSWORD, SENTINEL_CSRF])).toEqual([]);
            }
        });
    }
});

describe('the scrubbed error still tells what happened', () => {
    it('keeps the type, the message and the code that callers decide on', async () => {
        const dropped = (await error(async () => (await storeAgainst('drop')).createGuest(guest))) as Error & { code?: string };
        expect(dropped.name).toBe('AxiosError');
        expect(dropped.message).toBe('Network Error');
        expect(dropped.code).toBe('ERR_NETWORK');
        const timedOut = (await error(async () => (await storeAgainst('hang')).createGuest(guest))) as Error & { code?: string };
        expect(timedOut.code).toBe('ERR_CANCELED'); // the client's abort signal ends it
    });

    it('keeps the status of an answered failure', async () => {
        const e = (await error(async () => (await storeAgainst('403')).createGuest(guest))) as Error & { name: string };
        expect(e.name).toBe('CtForbiddenError');
        expect(e.message).toBe('ChurchTools said 403');
        const gone = (await error(async () => (await storeAgainst('404')).updateGuest(5, guest))) as Error & { status?: number };
        expect(gone.status).toBe(404);
    });
});
