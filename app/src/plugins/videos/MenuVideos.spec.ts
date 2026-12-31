import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ GET: vi.fn() }));

vi.mock('../../std.ts', () => ({ server }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../base/cot.ts', () => ({ default: class {} }));
vi.mock('../../base/profile.ts', () => ({ default: { get: async () => undefined } }));
vi.mock('../../stores/map.ts', () => ({ useMapStore: () => ({ hasNoChannels: false, worker: { db: { filter: async () => new Set() } } }) }));
vi.mock('../../stores/float.ts', () => ({ useFloatStore: () => ({}) }));
vi.mock('../../stores/livestream.ts', () => ({ useLivestreamStore: () => ({ supported: false }) }));
vi.mock('../../stores/video-relay.ts', () => ({ useVideoRelayStore: () => ({ supported: false, detect: async () => false }) }));
vi.mock('./VideoLeaseModal.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../../components/CloudTAK/util/MenuTemplate.vue', () => ({ default: { template: '<div><slot name="default" /></div>' } }));
vi.mock('../../components/CloudTAK/util/StandardItem.vue', () => ({ default: { template: '<div class="item"><slot /></div>' } }));
vi.mock('../../components/CloudTAK/util/EmptyInfo.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../../utils/time-settings.ts', async () => {
    const { formatTime } = await vi.importActual<typeof import('../../time.ts')>('../../time.ts');

    return { useFormatTime: () => (input: string, style: 'full' | 'relative') => formatTime(input, { style, timeZone: 'UTC' }) };
});
vi.mock('@tak-ps/vue-tabler', () => ({
    TablerNone: { template: '<div />' },
    TablerInput: { template: '<div />' },
    TablerAlert: { template: '<div />' },
    TablerPager: { template: '<div />' },
    TablerLoading: { template: '<div />' },
    TablerIconButton: { template: '<div />' },
    TablerRefreshButton: { template: '<div />' },
    TablerPillGroup: {
        emits: ['update:modelValue'],
        template: '<button data-pill="lease" @click="$emit(\'update:modelValue\', \'lease\')" />'
    },
}));

import MenuVideos from './MenuVideos.vue';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const MINUTE = 60 * 1000;

afterEach(() => vi.useRealTimers());

describe('MenuVideos lease list', () => {
    it('says how long each lease has left, and keeps saying it while open', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(NOW);

        const at = (minutes: number) => new Date(NOW + minutes * MINUTE).toISOString();
        const items = [at(180), at(61), at(-120), null].map((expiration, id) => ({ id, name: `L${id}`, expiration, source_type: 'unknown', proxy: null }));
        server.GET.mockImplementation(async (path: string) => {
            if (path === '/api/video/lease') return { data: { total: items.length, items } };
            return { data: { videoConnections: [] } };
        });

        const wrapper = mount(MenuVideos);
        await flushPromises();
        await wrapper.find('[data-pill="lease"]').trigger('click');
        await flushPromises();

        const rows = () => wrapper.findAll('.item').map((item) => {
            const line = item.find('.small');
            return [line.text(), ['text-red', 'text-yellow', 'text-blue'].find((c) => line.classes(c))];
        });
        expect(rows()).toEqual([
            ['Ends in 3 hours', undefined],
            ['Ends in 1 hour', undefined],
            ['Expired 2 hours ago', 'text-red'],
            ['Permanent', 'text-blue'],
        ]);

        await vi.advanceTimersByTimeAsync(2 * MINUTE);
        expect(rows()[1]).toEqual(['Ends in 59 minutes', 'text-yellow']);

        wrapper.unmount();
    });
});
