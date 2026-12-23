import { describe, expect, it, vi } from 'vitest';

// The shared test setup stubs localStorage, which is what Preferences stores in on the web
const stored = vi.hoisted(() => new Map<string, string>());
vi.mock('@capacitor/preferences', () => ({
    Preferences: {
        get: async ({ key }: { key: string }) => ({ value: stored.get(key) ?? null }),
        set: async ({ key, value }: { key: string; value: string }) => { stored.set(key, value); },
        remove: async ({ key }: { key: string }) => { stored.delete(key); }
    }
}));
vi.mock('./capacitor.ts', () => ({ isNativePlatform: () => false }));
vi.mock('../std.ts', () => ({
    server: { POST: vi.fn() },
    stdurl: (url: string) => new URL(url, 'https://example.com')
}));

import { createHash } from 'node:crypto';
import { APP_SCHEME, completeSSO, createChallenge, hasPendingSSO, ssoCallback, startSSO, versionAtLeast } from './sso.ts';

describe('sso', () => {
    it('reads the outcome of a login from a query', () => {
        expect(ssoCallback({ code: 'abc' })).toEqual({ code: 'abc' });
        expect(ssoCallback({ sso_error: 'Denied', code: 'abc' })).toEqual({ error: 'Denied' });
        expect(ssoCallback({ redirect: '/menu' })).toBeNull();
        expect(ssoCallback({ code: ['a', 'b'] })).toBeNull();
        expect(ssoCallback({ code: '' })).toBeNull();
    });

    it('creates a challenge the server accepts', async () => {
        const { verifier, challenge } = await createChallenge();

        expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(challenge).not.toEqual(verifier);
    });

    it('creates a challenge that is the SHA-256 of the verifier', async () => {
        const { verifier, challenge } = await createChallenge();
        expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
        expect((await createChallenge()).verifier).not.toBe(verifier);
    });

    it('uses the app ID as its URL scheme', () => {
        expect(APP_SCHEME).toBe('nz.tak.app');
    });

    it('refuses a code for a login this device did not start', async () => {
        await expect(completeSSO('abc')).rejects.toThrow(/not started on this device/);
    });

    it('compares app versions numerically', () => {
        expect(versionAtLeast('14.20.0', '14.20.0')).toBe(true);
        expect(versionAtLeast('14.100.0', '14.20.0')).toBe(true);
        expect(versionAtLeast('15.0', '14.20.0')).toBe(true);
        expect(versionAtLeast('14.19.2', '14.20.0')).toBe(false);
    });

    it('knows whether a login of this device may still come back', async () => {
        expect(await hasPendingSSO()).toBe(false);

        const assign = vi.fn();
        Object.defineProperty(window, 'location', { value: { assign, origin: 'https://example.com' }, configurable: true });
        await startSSO('/menu');
        expect(await hasPendingSSO()).toBe(true);

        // A login that was abandoned is not waited for
        vi.useFakeTimers();
        vi.setSystemTime(Date.now() + 11 * 60 * 1000);
        expect(await hasPendingSSO()).toBe(false);
        vi.useRealTimers();
    });
});
