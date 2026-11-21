import { describe, expect, it, vi } from 'vitest';
import { shareGuest } from '@/guests/share';

describe('shareGuest', () => {
    it('shared', async () => {
        const share = vi.fn().mockResolvedValue(undefined);
        expect(await shareGuest('x', { share })).toBe('shared');
        expect(share).toHaveBeenCalledWith({ text: 'x' });
    });
    it('AbortError is cancelled and does not copy', async () => {
        const writeText = vi.fn();
        const share = vi.fn().mockRejectedValue(new DOMException('no', 'AbortError'));
        expect(await shareGuest('x', { share, writeText })).toBe('cancelled');
        expect(writeText).not.toHaveBeenCalled();
    });
    it('no share: copied', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        expect(await shareGuest('x', { writeText })).toBe('copied');
        expect(writeText).toHaveBeenCalledWith('x');
    });
    it('other share failure falls back to the clipboard', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        expect(await shareGuest('x', { share: () => Promise.reject(new Error('x')), writeText })).toBe('copied');
    });
    it('neither: manual', async () => {
        expect(await shareGuest('x', {})).toBe('manual');
    });
});
