import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { reactive } from 'vue';

const store = reactive({
    state: 'idle',
    error: undefined as string | undefined,
    stream: undefined as unknown,
    lease: undefined as { id: number; name: string } | undefined,
    url: undefined as string | undefined,
    facing: 'environment',
    muted: true,
    started: undefined as number | undefined,
    supported: true,
    active: false,
    hasAudio: false,
    start: vi.fn(),
    stop: vi.fn(),
    flip: vi.fn(),
    setMuted: vi.fn(),
});

vi.mock('../../stores/livestream.ts', () => ({ useLivestreamStore: () => store }));

import MenuVideosLive from './MenuVideosLive.vue';

const stubs = {
    MenuTemplate: { template: '<div><slot name="buttons" /><slot name="default" /></div>' },
    TablerNone: { template: '<div />' },
    TablerAlert: { template: '<div />' },
    TablerIconButton: { template: '<div />' },
    VideoLeaseModal: {
        props: { lease: { type: Object, required: true }, readOnly: Boolean },
        emits: ['close', 'refresh'],
        template: '<div class="lease-modal" :data-lease="lease.id" :data-read-only="String(readOnly)"><button class="close" @click="$emit(\'close\')" /></div>',
    },
};

function live(): void {
    store.state = 'live';
    store.active = true;
    store.lease = { id: 308, name: 'Camera' };
    // What goes into the position report for other TAK clients
    store.url = 'rtsps://read308:secret@media.example.com:8555/abc';
}

describe('Go Live page stream details', () => {
    it('does not show the stream URL, which is what the position report carries and means nothing here', () => {
        live();
        const wrapper = mount(MenuVideosLive, { global: { stubs } });
        expect(wrapper.text()).not.toContain('Stream URL');
        expect(wrapper.html()).not.toContain('rtsps://');
    });

    it('offers the stream details only while live', () => {
        store.state = 'idle';
        store.active = false;
        store.lease = undefined;
        store.url = undefined;
        expect(mount(MenuVideosLive, { global: { stubs } }).text()).not.toContain('Stream details');
        live();
        expect(mount(MenuVideosLive, { global: { stubs } }).text()).toContain('Stream details');
    });

    it('opens the lease of the stream read only, and closes it again', async () => {
        live();
        const wrapper = mount(MenuVideosLive, { global: { stubs } });
        expect(wrapper.find('.lease-modal').exists()).toBe(false);
        const button = wrapper.findAll('button').find((b) => b.text().includes('Stream details'));
        await button!.trigger('click');
        const modal = wrapper.find('.lease-modal');
        expect(modal.exists()).toBe(true);
        expect(modal.attributes('data-lease')).toBe('308');
        expect(modal.attributes('data-read-only')).toBe('true');
        await wrapper.find('.close').trigger('click');
        expect(wrapper.find('.lease-modal').exists()).toBe(false);
    });
});
