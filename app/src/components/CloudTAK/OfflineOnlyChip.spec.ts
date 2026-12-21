import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    next: undefined as undefined | ((items: Array<Record<string, unknown>>) => void),
    push: vi.fn(),
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock('@capawesome/capacitor-network', () => ({
    Network: { getStatus: vi.fn(async () => ({ connectionType: 'WIFI' })), addListener: vi.fn(async () => ({ remove: () => undefined })) },
}));
vi.mock('../../base/overlay.ts', () => ({
    default: {
        liveList: () => ({
            subscribe: ({ next }: { next: (items: Array<Record<string, unknown>>) => void }) => {
                state.next = next;
                return { unsubscribe: vi.fn() };
            },
        }),
    },
}));

import OfflineOnlyChip from './OfflineOnlyChip.vue';
import { basemapsWithPacks } from '../../stores/modules/basemap-packs.ts';
import { setOfflineOnlyMode } from '../../stores/modules/offline-only.ts';

const basemap = (id: number, over: Record<string, unknown> = {}) => ({ mode: 'basemap', mode_id: String(id), visible: true, ...over });
const mounted: Array<{ unmount(): void }> = [];

async function open() {
    const wrapper = mount(OfflineOnlyChip);
    mounted.push(wrapper);
    await flushPromises();
    return wrapper;
}

beforeEach(() => {
    setOfflineOnlyMode('always');
    basemapsWithPacks.value = new Set([48]);
    state.push.mockClear();
});
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('OfflineOnlyChip', () => {
    it('shows while the setting is on and the basemap on the map has packs', async () => {
        const wrapper = await open();
        state.next!([basemap(48)]);
        await flushPromises();
        expect(wrapper.text()).toContain('Offline maps only');
    });

    it('is not shown for a basemap without packs, because that basemap still uses the network', async () => {
        const wrapper = await open();
        state.next!([basemap(7)]);
        await flushPromises();
        expect(wrapper.text()).toBe('');
    });

    it('is not shown while the setting is off, or on mobile data over Wi-Fi', async () => {
        const wrapper = await open();
        state.next!([basemap(48)]);
        setOfflineOnlyMode('off');
        await flushPromises();
        expect(wrapper.text()).toBe('');
        setOfflineOnlyMode('mobile');
        await flushPromises();
        expect(wrapper.text()).toBe('');
    });

    it('is not shown when no basemap is on the map, or it is hidden', async () => {
        const wrapper = await open();
        state.next!([]);
        await flushPromises();
        expect(wrapper.text()).toBe('');
        state.next!([basemap(48, { visible: false })]);
        await flushPromises();
        expect(wrapper.text()).toBe('');
    });

    it('follows a change of basemap', async () => {
        const wrapper = await open();
        state.next!([basemap(48)]);
        await flushPromises();
        expect(wrapper.text()).toContain('Offline maps only');
        state.next!([basemap(7)]);
        await flushPromises();
        expect(wrapper.text()).toBe('');
    });

    it('opens the Offline Maps screen when tapped', async () => {
        const wrapper = await open();
        state.next!([basemap(48)]);
        await flushPromises();
        await wrapper.find('button').trigger('click');
        expect(state.push).toHaveBeenCalledWith('/menu/basemaps/offline');
    });
});
