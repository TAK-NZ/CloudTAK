import { describe, expect, it } from 'vitest';
import { isNetworkTimeout, nextBootStep, MAX_BOOT_ATTEMPTS, MAX_SLOW_BOOT_ATTEMPTS, MAX_SLOW_BOOT_PAUSE_MS } from './boot-retry.ts';
describe('boot retry policy (TAK-NZ/CloudTAK#391)', () => {
    it('recognises the timeouts of the app and of the status check', () => {
        expect(isNetworkTimeout(new Error('The request timed out - check your connection and try again'))).toBe(true);
        expect(isNetworkTimeout(new Error('Configuration request timed out'))).toBe(true);
        expect(isNetworkTimeout(new Error('Server status check timed out after 10000ms'))).toBe(true);
        expect(isNetworkTimeout(new Error('Unauthorized'))).toBe(false);
        expect(isNetworkTimeout('timed out')).toBe(false);
    });
    it('keeps three attempts and the old message for any other failure', () => {
        const err = new Error('The server said no');
        expect(nextBootStep(1, err)).toEqual({ retry: true, delayMs: 1000, stage: 'Load failed - retrying…' });
        expect(nextBootStep(2, err)).toEqual({ retry: true, delayMs: 2000, stage: 'Load failed - retrying…' });
        expect(nextBootStep(MAX_BOOT_ATTEMPTS, err).retry).toBe(false);
    });
    it('keeps trying after a timeout, with a longer pause each time up to a cap', () => {
        const err = new Error('The request timed out - check your connection and try again');
        const pauses = Array.from({ length: 7 }, (_, i) => nextBootStep(i + 1, err).delayMs);
        expect(pauses).toEqual([2000, 4000, 8000, 16000, 30000, 30000, 30000]);
        expect(Math.max(...pauses)).toBe(MAX_SLOW_BOOT_PAUSE_MS);
        expect(nextBootStep(1, err).stage).toMatch(/slow/);
        expect(nextBootStep(MAX_SLOW_BOOT_ATTEMPTS - 1, err).retry).toBe(true);
        expect(nextBootStep(MAX_SLOW_BOOT_ATTEMPTS, err).retry).toBe(false);
    });
});
