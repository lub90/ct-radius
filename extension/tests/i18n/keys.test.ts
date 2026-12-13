import { describe, expect, it } from 'vitest';
import de from '@/i18n/de';
import en from '@/i18n/en';

function keys(value: unknown, prefix = ''): string[] {
    if (typeof value !== 'object' || value === null) return [prefix];
    return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

describe('i18n keys', () => {
    it('de and en have the same key set', () => {
        expect(keys(en).sort()).toEqual(keys(de).sort());
    });
});
