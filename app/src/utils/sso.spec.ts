import { afterEach, describe, expect, it, vi } from 'vitest';

// The shared test setup stubs localStorage, which is what Preferences stores in on the web
const stored = vi.hoisted(() => new Map<string, string>());
vi.mock('@capacitor/preferences', () => ({
    Preferences: {
        get: async ({ key }: { key: string }) => ({ value: stored.get(key) ?? null }),
        set: async ({ key, value }: { key: string; value: string }) => { stored.set(key, value); },
        remove: async ({ key }: { key: string }) => { stored.delete(key); }
    }
}));
const browser = vi.hoisted(() => ({ open: vi.fn(async () => undefined), close: vi.fn(async () => undefined) }));
vi.mock('@capacitor/browser', () => ({ Browser: browser }));
vi.mock('../std.ts', () => ({
    server: { POST: vi.fn() },
    stdurl: (url: string) => new URL(url, 'https://example.com')
}));

import { createHash } from 'node:crypto';
import { Capacitor } from '@capacitor/core';
import { APP_SCHEME, appCallback, completeSSO, createChallenge, hasPendingSSO, onAppSSOCallback, ssoCallback, startSSO, supportsNativeSSO, versionAtLeast } from './sso.ts';

describe('sso', () => {
    afterEach(() => {
        stored.clear();
    });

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

    it('reads the outcome of a login from the URL the app was opened with', () => {
        expect(appCallback('nz.tak.app://login?code=abc')).toEqual({ code: 'abc' });
        expect(appCallback('nz.tak.app://login?sso_error=Denied')).toEqual({ error: 'Denied' });
        expect(appCallback('nz.tak.app://other?code=abc')).toBeNull();
        expect(appCallback('https://example.com/login?code=abc')).toBeNull();
    });

    describe('desktop shell', () => {
        afterEach(() => {
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
        });

        it('is supported once the shell can return a login', async () => {
            expect(await supportsNativeSSO()).toBe(false);

            vi.stubGlobal('__cloudtakSSO', { take: vi.fn() });
            expect(await supportsNativeSSO()).toBe(true);
        });

        it('asks the server to return to the app by its URL scheme', async () => {
            vi.stubGlobal('__TAURI_INTERNALS__', {});
            const assign = vi.fn();
            vi.stubGlobal('location', { assign });

            await startSSO();

            const url = assign.mock.calls[0][0] as URL;
            expect(url.pathname).toBe('/api/login/oidc');
            expect(url.searchParams.get('app')).toBe('true');
            expect(url.searchParams.get('scheme')).toBe(APP_SCHEME);
            expect(url.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
        });

        it('receives the login the app was launched with and each later one', async () => {
            const take = vi.fn()
                .mockResolvedValueOnce('nz.tak.app://login?code=first')
                .mockResolvedValueOnce('nz.tak.app://login?sso_error=Denied')
                .mockResolvedValue(null);
            vi.stubGlobal('__cloudtakSSO', { take });

            const handler = vi.fn();
            const stop = await onAppSSOCallback(handler);
            await vi.waitFor(() => expect(handler).toHaveBeenCalledWith({ code: 'first' }));

            window.dispatchEvent(new Event('cloudtak:sso'));
            await vi.waitFor(() => expect(handler).toHaveBeenCalledWith({ error: 'Denied' }));

            stop();
            window.dispatchEvent(new Event('cloudtak:sso'));
            await Promise.resolve();
            expect(take).toHaveBeenCalledTimes(2);
        });
    });

    it('compares app versions numerically', () => {
        expect(versionAtLeast('14.20.0', '14.20.0')).toBe(true);
        expect(versionAtLeast('14.100.0', '14.20.0')).toBe(true);
        expect(versionAtLeast('15.0', '14.20.0')).toBe(true);
        expect(versionAtLeast('14.19.2', '14.20.0')).toBe(false);
    });

    describe('starting a login in the app', () => {
        afterEach(() => {
            vi.restoreAllMocks();
            browser.open.mockClear();
        });

        // Upstream's CloudTAK app registers io.cloudtak.app and sends no scheme, so the server cannot tell it from this app
        // unless this app says which it is - otherwise the login would return to whichever scheme the server falls back to
        it('says which URL scheme the login returns to', async () => {
            vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
            await startSSO();
            const url = new URL((browser.open.mock.calls[0] as unknown as [{ url: string }])[0].url);
            expect(url.pathname).toBe('/api/login/oidc');
            expect(url.searchParams.get('app')).toBe('true');
            expect(url.searchParams.get('scheme')).toBe('nz.tak.app');
            expect(url.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
        });

        it('sends no scheme for the web login, which returns to the login page', async () => {
            const assign = vi.fn();
            Object.defineProperty(window, 'location', { value: { assign, origin: 'https://example.com' }, configurable: true });
            await startSSO();
            const url = assign.mock.calls[0][0] as URL;
            expect(url.searchParams.get('scheme')).toBeNull();
            expect(url.searchParams.get('app')).toBeNull();
        });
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
