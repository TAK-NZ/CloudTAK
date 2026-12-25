/**
 * SSO login. The session never travels in a URL: the Identity Provider login
 * returns a one-time code, and only the verifier kept on the device that began
 * the login can exchange it. The web app is returned to on its login page; the
 * Capacitor and desktop apps, a different origin from the server, sign in
 * through the system browser and are returned to by their URL scheme.
 */
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Preferences } from '@capacitor/preferences';
import { server, stdurl } from '../std.ts';
import type { Login_CreateRes } from '../types.ts';
import { isNativePlatform, isTauriPlatform } from './capacitor.ts';

/** TAK-NZ: the scheme is the app ID, and matches the Android `custom_url_scheme` string, the iOS CFBundleURLSchemes, the desktop deep-link schemes and the server's MOBILE_APP_SCHEME */
export const APP_SCHEME = 'nz.tak.app';
const APP_CALLBACK = `${APP_SCHEME}://login?`;

/** A login that has not come back this long after it began is over: the server's state expires then */
const PENDING_MS = 10 * 60 * 1000;

/** First native build that registers the URL scheme - web bundles also reach older builds over the air */
export const NATIVE_SSO_VERSION = '14.20.0';

const PENDING_KEY = 'ssoPending';

export type SSOCallback = { code: string } | { error: string };

type Pending = { verifier: string; redirect?: string; started?: number };

/** Set by the desktop shell: resolves the callback URL the app was last opened with, once */
type DesktopSSO = { take: () => Promise<string | null> };

const DESKTOP_EVENT = 'cloudtak:sso';

function desktopSSO(): DesktopSSO | undefined {
    return (globalThis as { __cloudtakSSO?: DesktopSSO }).__cloudtakSSO;
}

export function versionAtLeast(version: string, minimum: string): boolean {
    const a = version.split('.').map((part) => parseInt(part) || 0);
    const b = minimum.split('.').map((part) => parseInt(part) || 0);

    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    }

    return true;
}

export async function supportsNativeSSO(): Promise<boolean> {
    if (desktopSSO()) return true;
    if (!isNativePlatform()) return false;

    try {
        const { version } = await App.getInfo();
        return versionAtLeast(version, NATIVE_SSO_VERSION);
    } catch (err) {
        console.warn('Failed to read the app version', err);
        return false;
    }
}

function base64url(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createChallenge(): Promise<{ verifier: string; challenge: string }> {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

/**
 * The outcome of a login, read from the query the client was returned to with
 */
export function ssoCallback(query: Record<string, unknown>): SSOCallback | null {
    if (typeof query.sso_error === 'string' && query.sso_error) return { error: query.sso_error };
    if (typeof query.code === 'string' && query.code) return { code: query.code };
    return null;
}

/**
 * @param redirect - In-App location to continue to once signed in
 */
export async function startSSO(redirect?: string): Promise<void> {
    const { verifier, challenge } = await createChallenge();

    // Outlives the page: the web app navigates away, and Android may recreate the app behind the browser
    await Preferences.set({ key: PENDING_KEY, value: JSON.stringify({ verifier, redirect, started: Date.now() } satisfies Pending) });

    const url = stdurl('/api/login/oidc');
    url.searchParams.set('challenge', challenge);

    // TAK-NZ: tell the server which app this is, so that the login returns to it and not to the scheme the server falls
    // back to for an app that does not say (upstream's CloudTAK app, which registers `io.cloudtak.app`)
    if (isNativePlatform()) {
        url.searchParams.set('app', 'true');
        url.searchParams.set('scheme', APP_SCHEME);
        await Browser.open({ url: url.toString() });
    } else {
        // The desktop shell sends a navigation off the app to the system browser
        if (isTauriPlatform()) {
            url.searchParams.set('app', 'true');
            url.searchParams.set('scheme', APP_SCHEME);
        }
        window.location.assign(url);
    }
}

/**
 * Whether this device began a login that may still come back - the forced SSO redirect waits for it
 */
export async function hasPendingSSO(): Promise<boolean> {
    const { value } = await Preferences.get({ key: PENDING_KEY });
    if (!value) return false;

    try {
        const { started } = JSON.parse(value) as Pending;
        return typeof started === 'number' && Date.now() - started < PENDING_MS;
    } catch {
        return false;
    }
}

export async function completeSSO(code: string): Promise<{ login: Login_CreateRes; redirect?: string }> {
    const { value } = await Preferences.get({ key: PENDING_KEY });
    if (!value) throw new Error('This login was not started on this device - Please try logging in again');

    await Preferences.remove({ key: PENDING_KEY });

    const { verifier, redirect } = JSON.parse(value) as Pending;

    const res = await server.POST('/api/login/oidc/exchange', {
        body: { code, verifier }
    });
    if (res.error) throw new Error(res.error.message);

    return { login: res.data, redirect };
}

export function appCallback(url: string): SSOCallback | null {
    if (!url.startsWith(APP_CALLBACK)) return null;

    return ssoCallback(Object.fromEntries(new URLSearchParams(url.slice(APP_CALLBACK.length))));
}

/**
 * Capacitor and the desktop shell hold a URL that launched the app until it is
 * listened for, so this also receives the login that the app was started to deliver
 */
export async function onAppSSOCallback(handler: (callback: SSOCallback) => void): Promise<() => void> {
    const desktop = desktopSSO();

    if (desktop) {
        const take = (): void => {
            void desktop.take().then((url) => {
                const callback = url ? appCallback(url) : null;
                if (callback) handler(callback);
            }).catch((err) => console.error('Failed to read the SSO login', err));
        };

        window.addEventListener(DESKTOP_EVENT, take);
        take();

        return () => { window.removeEventListener(DESKTOP_EVENT, take); };
    }

    const listener = await App.addListener('appUrlOpen', ({ url }) => {
        const callback = appCallback(url);
        if (!callback) return;

        // Android Custom Tabs cannot be closed programmatically
        void Browser.close().catch(() => undefined);

        handler(callback);
    });

    return () => { void listener.remove(); };
}

/**
 * TAK-NZ: sign out of the Identity Provider as well as the app, for a session the server ended. On the web that is a
 * redirect to /api/logout. In the app, /api/logout has to run in the system browser (where the IdP session lives) and
 * the app returns to its own login page, flagged so that forced SSO does not sign straight back in
 */
export async function ssoLogoutRedirect(): Promise<void> {
    if (!isNativePlatform()) {
        window.location.href = '/api/logout';
        return;
    }

    try {
        await Browser.open({ url: stdurl('/api/logout').toString() });
    } catch (err) {
        console.warn('Failed to open the SSO logout page', err);
    }

    window.location.href = '/login?signed_out=1';
}
