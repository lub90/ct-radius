import http from 'node:http';
import util from 'node:util';

/** Invented secrets of the leak guards; the server hands the CSRF sentinel out, the guards plant the others. */
export const SENTINEL_CSRF = 'SENTINEL-csrf-token-5f1c';
export const SENTINEL_PASSWORD = 'SENTINEL-pw-Zq7!';

export type Failure = '401' | '403' | '404' | '500' | 'drop' | 'hang';

export interface TestCt {
    baseUrl: string;
    /** Every request line the server saw. */
    seen: string[];
    close(): Promise<void>;
}

/**
 * A local HTTP server that answers like ChurchTools for the module lookup, the categories and the CSRF token, and fails
 * every write (`failure`; a read of the values answers `guestValues`) so the error path of the real client runs. Cookie-based like the browser: no login token.
 */
export async function startTestCt(failure: Failure, guestValues: string[] = []): Promise<TestCt> {
    const seen: string[] = [];
    const sockets = new Set<import('node:net').Socket>();
    const server = http.createServer((req, res) => {
        seen.push(`${req.method} ${req.url}`);
        res.setHeader('Access-Control-Allow-Origin', String(req.headers.origin));
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', String(req.headers['access-control-request-headers'] ?? ''));
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE');
        res.setHeader('content-type', 'application/json');
        const url = req.url ?? '';
        if (req.method === 'OPTIONS') return void res.writeHead(204).end();
        if (req.method === 'GET' && url === '/api/custommodules/ctradius') return void res.end(JSON.stringify({ data: { id: 7, shorty: 'ctradius' } }));
        if (req.method === 'GET' && url === '/api/custommodules/7/customdatacategories') {
            return void res.end(JSON.stringify({ data: ['settings', 'access', 'guests'].map((name, i) => ({ id: i + 1, name, shorty: name })) }));
        }
        if (req.method === 'GET' && /\/customdatacategories\/\d+\/customdatavalues$/.test(url)) {
            return void res.end(JSON.stringify({ data: guestValues.map((value, i) => ({ id: i + 1, dataCategoryId: 3, value })) }));
        }
        if (url === '/api/csrftoken') return void res.end(JSON.stringify({ data: SENTINEL_CSRF }));
        if (failure === 'drop') return void req.socket.destroy();
        if (failure === 'hang') return; // the client's timeout ends it
        res.statusCode = Number(failure);
        res.end(JSON.stringify({ message: `ChurchTools said ${failure}` }));
    });
    server.on('connection', (s) => {
        sockets.add(s);
        s.on('close', () => sockets.delete(s));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        seen,
        close: () => new Promise((resolve) => {
            sockets.forEach((s) => s.destroy());
            server.close(() => resolve());
        }),
    };
}

/** Every rendering of a value that could end up in a log, a dialog or the console. */
export function renderings(value: unknown): string[] {
    const out = [util.inspect(value, { depth: null }), util.format('%O', value), util.format('%s', value)];
    try {
        out.push(JSON.stringify(value) ?? '');
    } catch {
        out.push('(not serializable)');
    }
    if (value instanceof Error) out.push(value.message, value.stack ?? '', value.name);
    return out;
}

/** The secrets that must not be in any rendering: the sentinels, and a header named `Authorization` or the CSRF header. */
export function leaksIn(texts: string[], secrets: string[]): string[] {
    const hits: string[] = [];
    for (const text of texts) {
        for (const s of secrets) if (text.includes(s)) hits.push(s);
        // A header named so (`Authorization: ...`, `'CSRF-Token': ...`, `"authorization":`), not the word in a method name or text.
        if (/['"]?authorization['"]?\s*[:=]/i.test(text)) hits.push('Authorization header');
        if (/['"]?csrf-token['"]?\s*[:=]/i.test(text)) hits.push('CSRF-Token header');
    }
    return [...new Set(hits)];
}
