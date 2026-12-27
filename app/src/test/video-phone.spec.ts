import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
const release = vi.fn(async () => {});
const hold = vi.fn(() => release);

vi.mock('vue-router', async (original) => ({ ...(await original<object>()), useRouter: () => ({ push }) }));
vi.mock('../stores/device.ts', () => ({ useDeviceStore: () => ({ wakeLock: { hold } }) }));
vi.mock('../stores/map.ts', () => ({ useMapStore: () => ({ map: { on: vi.fn(), off: vi.fn(), fitBounds: vi.fn() } }) }));
vi.mock('../base/overlay.ts', () => ({ default: { loaded: [] } }));
vi.mock('../std.ts', () => ({ server: {}, std: vi.fn(), stdurl: vi.fn() }));
vi.mock('../lib/video-wall.ts', () => ({ notifyVideoWall: vi.fn() }));
vi.mock('../lib/video-map.ts', () => ({
    default: class {
        footprint = undefined;
        update = vi.fn();
        project = vi.fn();
        unproject = vi.fn();
        setOpacity = vi.fn();
        remove = vi.fn();
    },
}));
vi.mock('../components/util/video/klv.ts', async (original) => ({
    ...(await original<object>()),
    footprint: () => ({ centre: [174.78, -41.29], corners: [] }),
}));
vi.mock('../components/CloudTAK/util/FloatingPane.vue', () => ({
    default: { name: 'FloatingPane', template: '<div><slot name="actions" /><slot /></div>' },
}));
vi.mock('../components/util/VideoPlayer.vue', () => ({
    default: defineComponent({
        name: 'VideoPlayer',
        emits: ['telemetry', 'metadata', 'protocol', 'error'],
        setup(_props, { expose }) {
            const video = document.createElement('video');
            expose({ videoElement: () => video });
            return () => h('div', [h('video')]);
        },
    }),
}));

import FloatingVideo from '../components/CloudTAK/util/FloatingVideo.vue';
import VideoPlayer from '../components/util/VideoPlayer.vue';
import { useFloatStore } from '../stores/float.ts';
import { useAppStore } from '../stores/app.ts';

function open(mobile = true) {
    useAppStore().isMobileDetected = mobile;
    const floats = useFloatStore();
    floats.panes.set('video', { config: { url: 'https://example.invalid/live' } } as never);
    const wrapper = mount(FloatingVideo, {
        props: { uid: 'video' },
        global: {
            stubs: { TablerIconButton: { props: ['title'], template: '<button :title="title"><slot /></button>' } }
        }
    });
    const playing = () => wrapper.find('video').trigger('playing');
    return { wrapper, floats, playing };
}

describe('a video on a phone', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
    });

    it('fills the screen and comes back', async () => {
        const { wrapper, floats } = open();

        await wrapper.find('[title="Full screen"]').trigger('click');
        expect(floats.videoFullscreen).toBe('video');

        await wrapper.find('[title="Exit full screen"]').trigger('click');
        expect(floats.videoFullscreen).toBeUndefined();
        wrapper.unmount();
    });

    it('gives the screen back when closed while filling it', async () => {
        const { wrapper, floats } = open();
        await wrapper.find('[title="Full screen"]').trigger('click');

        wrapper.unmount();

        expect(floats.videoFullscreen).toBeUndefined();
    });

    it('leaves the menu for the map when shown on it', async () => {
        const { wrapper, floats } = open();
        wrapper.findComponent(VideoPlayer).vm.$emit('telemetry', {});
        await flushPromises();

        await wrapper.find('[title="Show on map"]').trigger('click');

        expect(floats.videoOnMap).toBe('video');
        expect(push).toHaveBeenCalledWith('/');
        wrapper.unmount();
    });

    it('keeps the screen on from the first picture until the pane closes', async () => {
        const { wrapper, playing } = open();

        await playing();
        await playing();
        expect(hold).toHaveBeenCalledOnce();
        expect(release).not.toHaveBeenCalled();

        wrapper.unmount();
        expect(release).toHaveBeenCalledOnce();
    });

    it('lets the screen sleep when the player gives up', async () => {
        const { wrapper, playing } = open();
        await playing();

        wrapper.findComponent(VideoPlayer).vm.$emit('error', new Error('gone'));

        expect(release).toHaveBeenCalledOnce();
        wrapper.unmount();
    });

    it('changes none of this on a desktop', async () => {
        const { wrapper, playing } = open(false);

        await playing();

        expect(wrapper.find('[title="Full screen"]').exists()).toBe(false);
        expect(hold).not.toHaveBeenCalled();
        wrapper.unmount();
    });
});
