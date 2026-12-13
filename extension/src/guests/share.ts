export interface ShareEnv {
    share?: (d: { text: string }) => Promise<void>;
    writeText?: (t: string) => Promise<void>;
}

/** Share menu first, then the clipboard; 'manual' when neither exists or the clipboard fails. */
export async function shareGuest(text: string, env: ShareEnv): Promise<'shared' | 'copied' | 'cancelled' | 'manual'> {
    if (env.share) {
        try {
            await env.share({ text });
            return 'shared';
        } catch (e) {
            if ((e as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
            // fall through to the clipboard
        }
    }
    return copyText(text, env);
}

/** Only the clipboard (the "Text kopieren" button). */
export async function copyText(text: string, env: ShareEnv): Promise<'copied' | 'manual'> {
    if (!env.writeText) return 'manual';
    try {
        await env.writeText(text);
        return 'copied';
    } catch {
        return 'manual';
    }
}
