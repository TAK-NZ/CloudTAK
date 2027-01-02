import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const config = vi.hoisted(() => ({
    peek: vi.fn(async (): Promise<Record<string, boolean>> => ({})),
    refresh: vi.fn(async (): Promise<Record<string, boolean>> => ({}))
}));

vi.mock('@tak-ps/vue-tabler', () => {
    const empty = { template: '<div />' };
    return {
        TablerModal: { template: '<div><slot /></div>' },
        TablerButton: { props: ['title'], template: '<button :title="title"><slot /></button>' },
        TablerInput: empty,
        TablerPillGroup: empty,
        TablerLoading: empty,
        TablerNone: empty
    };
});
vi.mock('../../../base/config.ts', () => ({ default: config }));
vi.mock('../../../stores/map.ts', () => ({
    useMapStore: () => ({ worker: { profile: { loadChannels: async () => [] }, conn: { sendCOT: vi.fn() } } })
}));
vi.mock('../../../std.ts', () => ({ server: {} }));
vi.mock('../../../base/contact.ts', () => ({ default: { list: async () => [] } }));
vi.mock('../../../base/subscription.ts', () => ({ default: { localList: async () => [] } }));
vi.mock('../util/Contact.vue', () => ({ default: { template: '<div />' } }));

import Share from './Share.vue';

const setting = (value: boolean) => ({ 'share::broadcast': value });

async function show() {
    const wrapper = mount(Share);
    await flushPromises();
    return wrapper;
}

const broadcast = '[title="Broadcast to All Users"]';

beforeEach(() => {
    config.peek.mockReset().mockResolvedValue({});
    config.refresh.mockReset().mockResolvedValue({});
});

describe('Share, Broadcast to All Users', () => {
    it('is offered when the deployment allows it', async () => {
        config.refresh.mockResolvedValue(setting(true));

        expect((await show()).find(broadcast).exists()).toBe(true);
    });

    it('is left out when the deployment turns it off, and Share takes the whole row', async () => {
        config.refresh.mockResolvedValue(setting(false));
        const wrapper = await show();

        expect(wrapper.find(broadcast).exists()).toBe(false);
        expect(wrapper.find('[title="Share to Selected"]').element.parentElement?.className).toBe('col-12');
    });

    it('follows the server over an older stored value', async () => {
        config.peek.mockResolvedValue(setting(true));
        config.refresh.mockResolvedValue(setting(false));

        expect((await show()).find(broadcast).exists()).toBe(false);
    });

    it('keeps the stored value when the server cannot be reached', async () => {
        config.peek.mockResolvedValue(setting(true));
        config.refresh.mockRejectedValue(new Error('offline'));

        expect((await show()).find(broadcast).exists()).toBe(true);
    });

    it('is hidden while nothing is known', async () => {
        config.refresh.mockRejectedValue(new Error('offline'));

        expect((await show()).find(broadcast).exists()).toBe(false);
    });
});
