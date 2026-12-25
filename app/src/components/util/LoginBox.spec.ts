import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const POST = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => ({ query: {} as Record<string, string>, fullPath: '/menu/settings' }));
const replace = vi.hoisted(() => vi.fn());
const startSSO = vi.hoisted(() => vi.fn());
const completeSSO = vi.hoisted(() => vi.fn());
const hasPendingSSO = vi.hoisted(() => vi.fn());
// TAK-NZ: mutable, so a test can turn SSO on and enforce it
const oidc = vi.hoisted(() => ({ enabled: true, enforced: false, discovery: 'https://sso.example.com', name: 'SSO', logo: '' }));

vi.mock('../../std.ts', () => ({
    server: { POST },
    setSessionRefresher: vi.fn()
}));

vi.mock('../../router.ts', () => ({ default: {} }));

vi.mock('vue-router', () => ({
    useRoute: () => route,
    useRouter: () => ({ replace })
}));

// The app shows the login page behind the system browser, the web page is navigated away from
const native = vi.hoisted(() => ({ value: false }));
vi.mock('../../utils/capacitor.ts', async (original) => ({
    ...await original<typeof import('../../utils/capacitor.ts')>(),
    isNativePlatform: () => native.value
}));
vi.mock('../../utils/sso.ts', async (original) => ({
    ...await original<typeof import('../../utils/sso.ts')>(),
    startSSO,
    completeSSO,
    hasPendingSSO
}));

// TAK-NZ: the app shows the login page behind the system browser, the web page is navigated away from
const native = vi.hoisted(() => ({ value: false }));
vi.mock('../../utils/capacitor.ts', async (original) => ({
    ...await original<typeof import('../../utils/capacitor.ts')>(),
    isNativePlatform: () => native.value
}));
vi.mock('../../utils/login-config.ts', () => ({
    loadLoginConfig: vi.fn(async () => {}),
    loginConfig: {
        loaded: true,
        login: undefined,
        passkey: { enabled: true },
        oidc
    }
}));

import LoginBox from './LoginBox.vue';
import { useAppStore } from '../../stores/app.ts';

const login = {
    token: `header.${btoa(JSON.stringify({ iat: 1, exp: 2 }))}.signature`,
    refresh: 'refresh',
    access: 'user',
    email: 'user@example.com',
    session: 'session'
};

async function render(renew: boolean, sso = false) {
    const appStore = useAppStore();
    vi.spyOn(appStore, 'getUsername').mockResolvedValue('user@example.com');
    vi.spyOn(appStore, 'getSSO').mockResolvedValue(sso);
    const setSSO = vi.spyOn(appStore, 'setSSO').mockResolvedValue();
    const persist = vi.spyOn(appStore, 'persistSession').mockResolvedValue();
    const wrapper = mount(LoginBox, { props: { renew } });
    await flushPromises();
    return { appStore, persist, setSSO, wrapper };
}

const button = (wrapper: ReturnType<typeof mount>, text: string) =>
    wrapper.findAll('button').find((b) => b.text() === text);

describe('LoginBox', () => {
    beforeEach(() => {
        POST.mockReset();
        replace.mockReset();
        startSSO.mockReset();
        completeSSO.mockReset();
        hasPendingSSO.mockReset();
        hasPendingSSO.mockResolvedValue(false);
        Object.assign(oidc, { enabled: true, enforced: false });
        native.value = false;
        startSSO.mockReset();
        route.query = {};
        setActivePinia(createPinia());
    });

    it('offers every sign in method on the login page', async () => {
        const { wrapper } = await render(false);

        expect(button(wrapper, 'Sign In')).toBeDefined();
        expect(button(wrapper, 'Not Me')).toBeDefined();
        // TAK-NZ: the passkey button is hidden while SSO is active
        expect(wrapper.text()).not.toContain('Sign in with Passkey');

        await button(wrapper, 'Sign in with SSO')!.trigger('click');
        expect(startSSO).toHaveBeenCalledWith(undefined);
    });

    it('shows that it is redirecting once Sign in with SSO is clicked', async () => {
        // The browser waits for the Identity Provider's page, nothing else on the page changes
        startSSO.mockReturnValueOnce(new Promise(() => {}));
        const { wrapper } = await render(false);
        await button(wrapper, 'Sign in with SSO')!.trigger('click');
        await flushPromises();
        expect(wrapper.text()).toContain('Redirecting to SSO...');
        expect(button(wrapper, 'Sign in with SSO')).toBeUndefined();
    });
    it('brings the form back when starting the SSO login fails', async () => {
        startSSO.mockRejectedValueOnce(new Error('OIDC is not configured'));
        const { wrapper } = await render(false);
        await button(wrapper, 'Sign in with SSO')!.trigger('click');
        await flushPromises();
        expect(wrapper.text()).not.toContain('Redirecting to SSO...');
        expect(wrapper.text()).toContain('OIDC is not configured');
        expect(button(wrapper, 'Sign in with SSO')).toBeDefined();
    });
    it('stays on the page in the app, where the system browser opens over it', async () => {
        native.value = true;
        const { wrapper } = await render(false);
        await button(wrapper, 'Sign in with SSO')!.trigger('click');
        await flushPromises();
        expect(startSSO).toHaveBeenCalled();
        expect(wrapper.text()).not.toContain('Redirecting to SSO...');
        expect(button(wrapper, 'Sign in with SSO')).toBeDefined();
    });
    it('drops the spinner when the page is restored from the back button', async () => {
        startSSO.mockReturnValueOnce(new Promise(() => {}));
        const { wrapper } = await render(false);
        await button(wrapper, 'Sign in with SSO')!.trigger('click');
        await flushPromises();
        const event = new Event('pageshow') as PageTransitionEvent;
        Object.defineProperty(event, 'persisted', { value: true });
        window.dispatchEvent(event);
        await flushPromises();
        expect(wrapper.text()).not.toContain('Redirecting to SSO...');
        expect(button(wrapper, 'Sign in with SSO')).toBeDefined();
    });
    it('offers a passkey when SSO is not active', async () => {
        oidc.enabled = false;
        const { wrapper } = await render(false);

        expect(button(wrapper, 'Sign In')).toBeDefined();
        expect(wrapper.text()).not.toContain('Sign in with SSO');
        expect(wrapper.text()).toContain('Sign in with Passkey');
    });

    it('goes straight to the Identity Provider when SSO is enforced', async () => {
        oidc.enforced = true;
        await render(false);

        expect(startSSO).toHaveBeenCalledWith(undefined);
    });

    it('stays on the login page when SSO is enforced but it was reached for a reason', async () => {
        oidc.enforced = true;

        const reasons: Array<Record<string, string>> = [{ local: 'true' }, { sso_error: 'Denied' }, { signed_out: '1' }];

        for (const query of reasons) {
            startSSO.mockReset();
            route.query = query;
            await render(false);
            expect(startSSO).not.toHaveBeenCalled();
        }

        // A login this device began is not started a second time over it
        startSSO.mockReset();
        route.query = {};
        hasPendingSSO.mockResolvedValue(true);
        await render(false);
        expect(startSSO).not.toHaveBeenCalled();
    });

    it('sends a System Administrator-only rejection to SSO', async () => {
        oidc.enforced = true;
        route.query = { local: 'true' };
        const { wrapper } = await render(false);

        POST.mockResolvedValueOnce({ error: { message: 'Username/Password login is restricted to System Administrators - Please use SSO' } });
        await wrapper.find('input[type=password]').setValue('secret');
        await button(wrapper, 'Sign In')!.trigger('click');
        await flushPromises();

        expect(startSSO).toHaveBeenCalled();
    });

    it('shows the reason a password login was rejected above the form', async () => {
        oidc.enabled = false;
        const { wrapper } = await render(false);

        POST.mockResolvedValueOnce({ error: { message: 'Invalid Username or Password' } });
        await wrapper.find('input[type=password]').setValue('wrong');
        await button(wrapper, 'Sign In')!.trigger('click');
        await flushPromises();

        expect(wrapper.text()).toContain('Login Failed');
        expect(wrapper.text()).toContain('Invalid Username or Password');
        expect(button(wrapper, 'Sign In')).toBeDefined();
        expect(wrapper.emitted('done')).toBeUndefined();

        // The message is cleared when the next attempt starts
        POST.mockReturnValue(new Promise(() => {}));
        await button(wrapper, 'Sign In')!.trigger('click');
        await flushPromises();
        expect(wrapper.text()).not.toContain('Login Failed');
    });

    it('exchanges the code an SSO login returns with', async () => {
        route.query = { code: 'one-time', redirect: '/menu' };
        completeSSO.mockResolvedValueOnce({ login, redirect: '/menu/settings' });

        const { persist, setSSO, wrapper } = await render(false);

        expect(replace).toHaveBeenCalledWith({ query: { redirect: '/menu' } });
        expect(completeSSO).toHaveBeenCalledWith('one-time');
        expect(persist).toHaveBeenCalledWith(expect.objectContaining({ token: login.token, username: login.email }));
        expect(setSSO).toHaveBeenCalledWith(true);
        expect(wrapper.emitted('done')).toEqual([['/menu/settings']]);
    });

    it('shows why an SSO login failed', async () => {
        route.query = { sso_error: 'User is disabled' };

        const { wrapper } = await render(false);

        expect(wrapper.text()).toContain('User is disabled');
        expect(completeSSO).not.toHaveBeenCalled();
        expect(wrapper.emitted('done')).toBeUndefined();

        completeSSO.mockRejectedValueOnce(new Error('Login verification failed'));
        route.query = { code: 'one-time' };

        const failed = await render(false);
        await flushPromises();

        expect(failed.wrapper.text()).toContain('Login verification failed');
        expect(button(failed.wrapper, 'Sign In')).toBeDefined();
    });

    it('renews an SSO session by signing in again', async () => {
        const { appStore, wrapper } = await render(true, true);
        appStore.user = true;
        appStore.setCertificateStatus({ certRenewalRequired: true, certExpired: true });
        await flushPromises();

        expect(wrapper.text()).toContain('Sign in again to issue a new one');
        expect(wrapper.find('input').exists()).toBe(false);
        expect(button(wrapper, 'Renew Certificate')).toBeUndefined();

        await button(wrapper, 'Renew with SSO')!.trigger('click');
        expect(startSSO).toHaveBeenCalledWith('/menu/settings');
        // Not "Renewing Certificate": the certificate is issued after the sign in
        await flushPromises();
        expect(wrapper.text()).toContain('Redirecting to SSO...');
        expect(wrapper.text()).not.toContain('Renewing Certificate');
    });

    it('only asks for a password when renewing', async () => {
        const { appStore, wrapper } = await render(true);
        appStore.user = true;
        appStore.setCertificateStatus({ certRenewalRequired: true });
        await flushPromises();

        expect(wrapper.text()).toContain('user@example.com');
        expect(wrapper.text()).not.toContain('Sign in with');
        expect(button(wrapper, 'Not Me')).toBeUndefined();

        await button(wrapper, 'Not Now')!.trigger('click');
        expect(appStore.certificatePrompt).toBe(false);

        // Still expiring stays dismissed, revoked prompts again
        appStore.setCertificateStatus({ certRenewalRequired: true });
        expect(appStore.certificatePrompt).toBe(false);
        appStore.setCertificateStatus({ certRenewalRequired: true, certExpired: true });
        expect(appStore.certificatePrompt).toBe(true);
    });

    it('keeps a revoked certificate prompt open until renewal succeeds', async () => {
        const { appStore, wrapper } = await render(true);
        appStore.user = true;
        appStore.setCertificateStatus({ certRenewalRequired: true, certExpired: true });
        await flushPromises();

        expect(button(wrapper, 'Not Now')).toBeUndefined();
        expect(button(wrapper, 'Sign Out')).toBeDefined();

        POST.mockResolvedValueOnce({ error: { message: 'Invalid password' } });
        await wrapper.find('input').setValue('wrong');
        await button(wrapper, 'Renew Certificate')!.trigger('click');
        await flushPromises();

        expect(wrapper.text()).toContain('Invalid password');
        expect(appStore.certificatePrompt).toBe(true);

        POST.mockResolvedValueOnce({ data: {} });
        await button(wrapper, 'Renew Certificate')!.trigger('click');
        await flushPromises();

        expect(POST).toHaveBeenLastCalledWith('/api/login/certificate', { body: { password: 'wrong' } });
        expect(appStore.certificatePrompt).toBe(false);
        expect(wrapper.emitted('done')).toHaveLength(1);
    });
});
