import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const GET = vi.hoisted(() => vi.fn());

vi.mock('../std.ts', () => ({
    server: { GET },
    setSessionRefresher: vi.fn()
}));

vi.mock('../router.ts', () => ({ default: {} }));

import { useAppStore } from './app.ts';

describe('appStore.checkCertificate', () => {
    beforeEach(() => {
        GET.mockReset();
        setActivePinia(createPinia());
    });

    it('records what the server says about the certificate', async () => {
        const appStore = useAppStore();
        GET.mockResolvedValueOnce({ response: { status: 200 }, data: { certRenewalRequired: true, certExpired: true } });

        expect(await appStore.checkCertificate()).toBe(true);
        expect(appStore.certificate.required).toBe(true);
    });

    // TAK-NZ: the server ends the sessions of a locked account and of a certificate that TAK Server rejects
    it('signs in again when the server answers 401', async () => {
        const appStore = useAppStore();
        const sessionExpired = vi.spyOn(appStore, 'sessionExpired').mockResolvedValue();
        GET.mockResolvedValueOnce({ response: { status: 401 }, error: { message: 'sign in again' } });

        expect(await appStore.checkCertificate()).toBe(false);
        expect(sessionExpired).toHaveBeenCalledOnce();
        expect(appStore.certificate.required).toBe(false);
    });

    it('keeps the session when the check did not complete', async () => {
        const appStore = useAppStore();
        const sessionExpired = vi.spyOn(appStore, 'sessionExpired').mockResolvedValue();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        GET.mockResolvedValueOnce({ response: { status: 500 }, error: { message: 'boom' } });

        expect(await appStore.checkCertificate()).toBe(false);
        expect(sessionExpired).not.toHaveBeenCalled();
    });
});
