import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../std.ts', () => ({
    server: { POST: vi.fn() },
    setSessionRefresher: vi.fn()
}));

vi.mock('../router.ts', () => ({ default: {} }));

import { useAppStore } from './app.ts';

const MINUTE = 60 * 1000;

describe('appStore.signInAgain', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
    });

    function store(expiry: number) {
        const appStore = useAppStore();
        appStore.user = true;
        appStore.tokenExpiry = expiry;
        const clearSession = vi.spyOn(appStore, 'clearSession').mockResolvedValue();
        const routeLogin = vi.spyOn(appStore, 'routeLogin').mockResolvedValue();
        return { appStore, clearSession, routeLogin };
    }

    // A web session has an absolute lifetime, so a refresh at the end of it returns a token that ends at the same time
    it('goes to the login page when the refresh does not extend the session', async () => {
        const end = Date.now() + 11 * MINUTE;
        const { appStore, clearSession, routeLogin } = store(end);
        vi.spyOn(appStore, 'refreshSession').mockImplementation(async () => {
            appStore.tokenExpiry = end;
            return 'token';
        });

        await appStore.signInAgain();

        expect(clearSession).toHaveBeenCalledOnce();
        expect(routeLogin).toHaveBeenCalledOnce();
        expect(appStore.user).toBe(false);
    });

    it('stays when the refresh extends the session', async () => {
        const end = Date.now() + 11 * MINUTE;
        const { appStore, clearSession, routeLogin } = store(end);
        vi.spyOn(appStore, 'refreshSession').mockImplementation(async () => {
            appStore.tokenExpiry = end + 16 * 60 * MINUTE;
            return 'token';
        });

        await appStore.signInAgain();

        expect(clearSession).not.toHaveBeenCalled();
        expect(routeLogin).not.toHaveBeenCalled();
        expect(appStore.user).toBe(true);
    });

    it('goes to the login page when the session cannot be refreshed', async () => {
        const { appStore, routeLogin } = store(Date.now() + 11 * MINUTE);
        vi.spyOn(appStore, 'refreshSession').mockResolvedValue(undefined);

        await appStore.signInAgain();

        expect(routeLogin).toHaveBeenCalledOnce();
    });

    it('sessionExpired keeps a refreshed session, as before', async () => {
        const { appStore, routeLogin } = store(Date.now() + MINUTE);
        vi.spyOn(appStore, 'refreshSession').mockResolvedValue('token');

        await appStore.sessionExpired();

        expect(routeLogin).not.toHaveBeenCalled();
    });
});
