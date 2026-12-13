import { describe, expect, it } from 'vitest';
import { pickLanguage } from '@/i18n';

describe('pickLanguage', () => {
    it('maps a regional German tag to de', () => expect(pickLanguage(['de-AT'])).toBe('de'));
    it('skips unsupported languages', () => expect(pickLanguage(['fr', 'en-GB'])).toBe('en'));
    it('falls back to en', () => expect(pickLanguage([])).toBe('en'));
});
