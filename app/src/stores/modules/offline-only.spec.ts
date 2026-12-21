import { describe, it, expect, vi, beforeEach } from 'vitest';
import { nextTick } from 'vue';

const network = vi.hoisted(() => ({
    status: { connectionType: 'WIFI', expensive: false, ultraConstrained: null } as Record<string, unknown>,
    listener: undefined as undefined | ((status: Record<string, unknown>) => void),
    removed: vi.fn(),
}));
vi.mock('@capawesome/capacitor-network', () => ({
    Network: {
        getStatus: vi.fn(async () => network.status),
        addListener: vi.fn(async (_name: string, fn: (status: Record<string, unknown>) => void) => {
            network.listener = fn;
            return { remove: network.removed };
        }),
    },
}));

async function load(saved?: string) {
    vi.resetModules();
    const store: Record<string, string> = saved ? { 'cloudtak-offline-maps-only': saved } : {};
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => { store[key] = value; },
    });
    return { mod: await import('./offline-only.ts'), store };
}

beforeEach(() => {
    vi.clearAllMocks();
    network.status = { connectionType: 'WIFI', expensive: false, ultraConstrained: null };
    network.listener = undefined;
});

describe('the setting', () => {
    it('is off unless the person chose otherwise, and ignores a value it does not know', async () => {
        expect((await load()).mod.offlineOnlyMode.value).toBe('off');
        expect((await load('mobile')).mod.offlineOnlyMode.value).toBe('mobile');
        expect((await load('nonsense')).mod.offlineOnlyMode.value).toBe('off');
    });

    it('is kept on the device', async () => {
        const { mod, store } = await load();
        mod.setOfflineOnlyMode('always');
        expect(mod.offlineOnlyMode.value).toBe('always');
        expect(store['cloudtak-offline-maps-only']).toBe('always');
    });

    it('still works for this session when it cannot be saved', async () => {
        const { mod } = await load();
        vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('full'); } });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        mod.setOfflineOnlyMode('mobile');
        expect(mod.offlineOnlyMode.value).toBe('mobile');
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe('what counts as a metered link', () => {
    it('is mobile data, satellite, a link the system calls metered or constrained, and nothing else', async () => {
        const { mod } = await load();
        expect(mod.isMeteredLink({ connectionType: 'CELLULAR' })).toBe(true);
        expect(mod.isMeteredLink({ connectionType: 'SATELLITE' })).toBe(true);
        expect(mod.isMeteredLink({ connectionType: 'WIFI', expensive: true })).toBe(true);
        expect(mod.isMeteredLink({ connectionType: 'UNKNOWN', ultraConstrained: true })).toBe(true);
        expect(mod.isMeteredLink({ connectionType: 'WIFI', expensive: false })).toBe(false);
        expect(mod.isMeteredLink({ connectionType: 'ETHERNET' })).toBe(false);
        expect(mod.isMeteredLink({ connectionType: 'UNKNOWN', expensive: null })).toBe(false);
        expect(mod.isMeteredLink({})).toBe(false);
    });

    it('turns the setting on as chosen', async () => {
        const { mod } = await load();
        expect(mod.isOfflineOnlyActive('off', true)).toBe(false);
        expect(mod.isOfflineOnlyActive('mobile', false)).toBe(false);
        expect(mod.isOfflineOnlyActive('mobile', true)).toBe(true);
        expect(mod.isOfflineOnlyActive('always', false)).toBe(true);
    });
});

describe('following the link', () => {
    it('turns on over mobile data and off again on Wi-Fi, and says when the basemap should ask again', async () => {
        const { mod } = await load('mobile');
        const changed = vi.fn();
        const stop = mod.watchOfflineOnly(changed);
        await vi.waitFor(() => expect(network.listener).toBeDefined());
        await nextTick();
        expect(mod.offlineOnlyActive.value).toBe(false);

        network.listener!({ connectionType: 'CELLULAR' });
        await nextTick();
        expect(mod.offlineOnlyActive.value).toBe(true);
        expect(mod.onMeteredLink.value).toBe(true);
        expect(changed).toHaveBeenCalledTimes(1);

        network.listener!({ connectionType: 'WIFI', expensive: false });
        await nextTick();
        expect(mod.offlineOnlyActive.value).toBe(false);
        expect(changed).toHaveBeenCalledTimes(2);
        stop();
    });

    it('starts on a metered link when the app opens on one', async () => {
        network.status = { connectionType: 'CELLULAR' };
        const { mod } = await load('mobile');
        const stop = mod.watchOfflineOnly(vi.fn());
        await vi.waitFor(() => expect(mod.offlineOnlyActive.value).toBe(true));
        stop();
    });

    it('says when the person changes the setting, but not when the link changes with it off', async () => {
        const { mod } = await load('off');
        const changed = vi.fn();
        const stop = mod.watchOfflineOnly(changed);
        await vi.waitFor(() => expect(network.listener).toBeDefined());
        network.listener!({ connectionType: 'CELLULAR' });
        await nextTick();
        expect(changed).not.toHaveBeenCalled();
        mod.setOfflineOnlyMode('always');
        await nextTick();
        expect(changed).toHaveBeenCalledTimes(1);
        stop();
    });

    it('stops listening when stopped', async () => {
        const { mod } = await load('mobile');
        const stop = mod.watchOfflineOnly(vi.fn());
        await vi.waitFor(() => expect(network.listener).toBeDefined());
        stop();
        await vi.waitFor(() => expect(network.removed).toHaveBeenCalled());
    });
});
