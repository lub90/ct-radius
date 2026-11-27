import { createClient } from 'ct-utils';

export type CtClient = ReturnType<typeof createClient>;

/** Headers that identify the operator's session; none of them belongs in an error. */
const SESSION_HEADERS = ['authorization', 'csrf-token', 'cookie'];

function scrubHeaders(headers: unknown): void {
    if (!headers || typeof headers !== 'object') return;
    const bag = headers as Record<string, unknown> & { delete?: (name: string) => unknown };
    for (const key of Object.keys(bag)) {
        if (SESSION_HEADERS.includes(key.toLowerCase())) delete bag[key];
        else if (bag[key] && typeof bag[key] === 'object') scrubHeaders(bag[key]); // axios' common/get/post defaults
    }
    if (typeof bag.delete === 'function') for (const name of ['Authorization', 'CSRF-Token', 'Cookie']) bag.delete(name);
}

function scrubConfig(config: unknown): void {
    if (!config || typeof config !== 'object') return;
    const c = config as { data?: unknown; headers?: unknown };
    c.data = undefined; // the request body: the guest's password, the settings
    scrubHeaders(c.headers);
}

/**
 * A failed request must not carry what it sent. The ct-utils client strips the login token, but in the browser there is
 * none: a request that gets no answer (network error, timeout) reaches the callers as an axios error whose `config`
 * holds the request body (a guest's password) and the `CSRF-Token` header, and whose `JSON.stringify`, `util.inspect` and
 * console rendering print both. Answered failures are mapped to ct-utils' own errors, which don't. This removes body,
 * session headers, request objects, `cause` and `event` from the error before anyone sees it. The status and the response stay,
 * so what the callers decide on is unchanged.
 */
export function protectErrors(client: CtClient): void {
    const ax = (client as unknown as { ax: { interceptors: { response: { use(ok: undefined, fail: (e: unknown) => unknown): void } } } }).ax;
    ax.interceptors.response.use(undefined, (error: unknown) => {
        const e = error as { config?: unknown; response?: { config?: unknown; request?: unknown }; request?: unknown; cause?: unknown; event?: unknown } | null;
        if (e && typeof e === 'object') {
            scrubConfig(e.config);
            scrubConfig(e.response?.config);
            for (const holder of [e, e.response]) {
                if (holder && 'request' in holder) holder.request = undefined;
            }
            // `cause`, and the `event` of a failed XMLHttpRequest, lead back to the request with all its headers.
            if ('cause' in e) delete e.cause;
            if ('event' in e) delete e.event;
        }
        return Promise.reject(error);
    });
}

/** The one ChurchTools client of the page (cookie session, no login token), with its errors scrubbed. */
export function createBrowserClient(options: Parameters<typeof createClient>[0] = {}): CtClient {
    const client = createClient(options);
    protectErrors(client);
    return client;
}
