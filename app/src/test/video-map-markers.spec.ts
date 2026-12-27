import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, h, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const update = vi.fn();

const markers = vi.hoisted(() => ({
    onTelemetry: vi.fn(),
    grounded: vi.fn((telemetry: object, onMap: boolean) => ({ ...telemetry, grounded: true, onMap })),
    corrected: vi.fn((found: object) => ({ ...found, corrected: true })),
    clear: vi.fn(),
    cancel: vi.fn(),
}));

vi.mock('../components/util/video/use-video-markers.ts', () => ({
    useVideoMarkers: () => ({
        ...markers,
        available: ref(false),
        shown: ref(false),
        aligning: ref(false),
        picking: ref(undefined),
        alignedAt: ref(undefined),
        lost: ref(false),
        ground: ref(undefined),
        points: ref([]),
    }),
}));
vi.mock('vue-router', async (original) => ({ ...(await original<object>()), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../stores/map.ts', () => ({ useMapStore: () => ({ map: { on: vi.fn(), off: vi.fn(), isZooming: () => false } }) }));
vi.mock('../base/overlay.ts', () => ({ default: { loaded: [] } }));
vi.mock('../std.ts', () => ({ server: {}, std: vi.fn(), stdurl: vi.fn() }));
vi.mock('../lib/video-wall.ts', () => ({ notifyVideoWall: vi.fn() }));
vi.mock('../lib/video-map.ts', () => ({
    default: class {
        update = update;
        unproject = vi.fn();
        remove = vi.fn();
    },
}));
vi.mock('../components/util/video/klv.ts', async (original) => ({
    ...(await original<object>()),
    footprint: (telemetry: { n: number }) => ({ n: telemetry.n }),
}));
vi.mock('../components/CloudTAK/util/FloatingPane.vue', () => ({
    default: { name: 'FloatingPane', template: '<div><slot /></div>' },
}));
vi.mock('../components/util/VideoPlayer.vue', () => ({
    default: defineComponent({
        name: 'VideoPlayer',
        emits: ['telemetry', 'metadata', 'protocol', 'error'],
        setup(_props, { expose }) {
            expose({ videoElement: () => document.createElement('video') });
            return () => h('div');
        },
    }),
}));

import FloatingVideo from '../components/CloudTAK/util/FloatingVideo.vue';
import VideoPlayer from '../components/util/VideoPlayer.vue';
import { useFloatStore } from '../stores/float.ts';

function open() {
    useFloatStore().panes.set('video', { config: { url: 'https://example.invalid/live' } } as never);
    const wrapper = mount(FloatingVideo, { props: { uid: 'video' } });
    return { wrapper, player: wrapper.findComponent(VideoPlayer).vm };
}

describe('a video on the map beside markers in the picture', () => {
    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => vi.useRealTimers());

    it('gives the markers every packet, and the map the latest every 200 ms', () => {
        const { wrapper, player } = open();

        for (const n of [1, 2, 3]) player.$emit('telemetry', { n });

        expect(markers.onTelemetry).toHaveBeenCalledTimes(3);
        expect(update).toHaveBeenCalledOnce();

        vi.advanceTimersByTime(200);
        expect(update).toHaveBeenCalledTimes(2);
        expect(update).toHaveBeenLastCalledWith({ n: 3, corrected: true });
        wrapper.unmount();
    });

    it('draws the footprint stood on the terrain and moved by the alignment', () => {
        const { wrapper, player } = open();

        player.$emit('telemetry', { n: 1 });

        expect(markers.grounded).toHaveBeenCalledWith({ n: 1 }, false);
        expect(markers.corrected).toHaveBeenCalledWith({ n: 1 }, { n: 1, grounded: true, onMap: false });
        expect(update).toHaveBeenCalledWith({ n: 1, corrected: true });
        wrapper.unmount();
    });

    it('forgets the markers along with the footprint when playback loses the telemetry', () => {
        const { wrapper, player } = open();

        player.$emit('protocol', 'webrtc');
        expect(markers.clear).not.toHaveBeenCalled();

        player.$emit('protocol', 'hls');
        expect(markers.clear).toHaveBeenCalledOnce();
        wrapper.unmount();
    });
});
