import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Status = { connected: boolean; connectionType: string; constrained: boolean | null; expensive: boolean | null; ultraConstrained: boolean | null; internetReachable: boolean | null };

const plugin = vi.hoisted(() => {
    const state = { status: null as unknown, onChange: null as null | ((s: unknown) => void) };
    return {
        state,
        Network: {
            getStatus: vi.fn(async () => state.status),
            addListener: vi.fn(async (_name: string, cb: (s: unknown) => void) => {
                state.onChange = cb;
                return { remove: vi.fn(async () => undefined) };
            }),
        },
    };
});
vi.mock('@capawesome/capacitor-network', () => ({
    Network: plugin.Network,
    ConnectionType: { Unknown: 'unknown', Wifi: 'wifi', Cellular: 'cellular', None: 'none' },
}));

import { NetworkStatus, LOW_DATA_STORAGE_KEY } from './network.ts';

const wifi: Status = { connected: true, connectionType: 'wifi', constrained: false, expensive: false, ultraConstrained: false, internetReachable: true };

async function flush() {
    await new Promise((r) => setTimeout(r, 30));
}

let heard: Array<{ type: string; body: { online: boolean; lowData?: boolean } }>;
let listener: BroadcastChannel;

// The shared test setup stubs localStorage with functions that store nothing
const store = new Map<string, string>();

beforeEach(() => {
    store.clear();
    vi.mocked(localStorage.getItem).mockImplementation((key: string) => store.get(key) ?? null);
    vi.mocked(localStorage.setItem).mockImplementation((key: string, value: string) => { store.set(key, value); });
    heard = [];
    listener = new BroadcastChannel('cloudtak');
    listener.onmessage = (ev) => heard.push(ev.data);
});

afterEach(() => {
    listener.close();
});

describe('NetworkStatus: low-data mode (TAK-NZ/CloudTAK#354)', () => {
    it('is off on an unconstrained network and follows the plugin signals in auto', async () => {
        plugin.state.status = wifi;
        const net = new NetworkStatus();
        await net.init();
        expect(net.lowDataSetting).toBe('auto');
        expect(net.isLowData).toBe(false);

        const seen: boolean[] = [];
        net.onLowDataChange((on) => seen.push(on));

        plugin.state.onChange!({ ...wifi, connectionType: 'cellular', ultraConstrained: true });
        await flush();
        expect(net.isLowData).toBe(true);
        expect(seen).toEqual([true]);
        expect(heard.at(-1)?.body).toEqual({ online: true, lowData: true, lowDataReason: 'ultra' });
        expect(net.lowDataReason).toBe('ultra');

        // The same status again is not a change
        plugin.state.onChange!({ ...wifi, ultraConstrained: true });
        expect(seen).toEqual([true]);

        plugin.state.onChange!(wifi);
        await flush();
        expect(net.isLowData).toBe(false);
        expect(seen).toEqual([true, false]);
        await net.destroy();
    });

    it('does not count a metered network on its own', async () => {
        plugin.state.status = { ...wifi, connectionType: 'cellular', expensive: true };
        const net = new NetworkStatus();
        await net.init();
        expect(net.isLowData).toBe(false);
        await net.destroy();
    });

    it('keeps the user choice on this device, and it overrides the signals', async () => {
        plugin.state.status = { ...wifi, constrained: true };
        const net = new NetworkStatus();
        await net.init();
        expect(net.isLowData).toBe(true);

        net.setLowDataSetting('never');
        await flush();
        expect(net.isLowData).toBe(false);
        expect(localStorage.getItem(LOW_DATA_STORAGE_KEY)).toBe('never');
        expect(heard.at(-1)?.body).toEqual({ online: true, lowData: false, lowDataReason: null });

        // A new instance, as after an app restart, reads it back
        const again = new NetworkStatus();
        expect(again.lowDataSetting).toBe('never');
        expect(again.isLowData).toBe(false);

        net.setLowDataSetting('always');
        expect(net.isLowData).toBe(true);
        expect(net.lowDataReason).toBe('constrained');
        expect(new NetworkStatus().isLowData).toBe(true);
        await net.destroy();
    });

    it('is on from the start when the user chose always, before the signals arrive', () => {
        localStorage.setItem(LOW_DATA_STORAGE_KEY, 'always');
        const net = new NetworkStatus();
        expect(net.isLowData).toBe(true);
        expect(net.lowDataReason).toBe('setting');
    });

    it('ignores a value in storage that it does not know', () => {
        localStorage.setItem(LOW_DATA_STORAGE_KEY, 'maybe');
        const net = new NetworkStatus();
        expect(net.lowDataSetting).toBe('auto');
        expect(net.isLowData).toBe(false);
    });
});
