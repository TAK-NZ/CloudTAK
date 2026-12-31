import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
    GET: vi.fn(),
    POST: vi.fn(),
    PATCH: vi.fn(),
    DELETE: vi.fn(),
}));

vi.mock('../../std.ts', () => ({ server }));
vi.mock('@tak-ps/vue-tabler', () => ({
    TablerModal: { template: '<div><slot /></div>' },
    TablerLoading: { template: '<div />' },
    TablerDelete: { template: '<div />' },
    TablerRefreshButton: { template: '<div />' },
    TablerIconButton: {
        props: ['title'],
        template: '<button :data-title="title"><slot /></button>'
    },
    TablerPillGroup: {
        props: ['modelValue', 'options'],
        emits: ['update:modelValue'],
        template: '<div><button v-for="o in options" :key="o.value" :data-pill="o.value" @click="$emit(\'update:modelValue\', o.value)">{{ o.label }}</button></div>'
    },
    TablerEnum: {
        props: ['modelValue', 'options', 'label'],
        emits: ['update:modelValue'],
        template: '<select :data-label="label" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="o in options" :key="o" :value="o">{{ o }}</option></select>'
    },
    TablerToggle: { props: ['label'], template: '<div data-toggle>{{ label }}</div>' },
    TablerInput: { props: ['label'], template: '<div data-input>{{ label }}</div>' },
}));
vi.mock('../../components/util/GroupSelect.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../../utils/time-settings.ts', async () => {
    const { formatTime } = await vi.importActual<typeof import('../../time.ts')>('../../time.ts');

    return {
        useFormatTime: () => (input: string | number, style: 'full' | 'relative') => formatTime(input, { style, timeZone: 'UTC', clock: '24 Hour' })
    };
});

import VideoLeaseModal from './VideoLeaseModal.vue';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const HOUR = 60 * 60 * 1000;

const PROTOCOLS = {
    rtsp: { name: 'RTSP', url: 'rtsp://{{username}}:{{password}}@media.example.com:8554/abc', encrypted: false },
    rtmps: { name: 'RTMPS', url: 'rtmps://media.example.com:1936/abc?user={{username}}&pass={{password}}', encrypted: true },
    srt: { name: 'SRT', url: 'srt://media.example.com:8890?streamid={{mode}}:abc:{{username}}:{{password}}', encrypted: true },
    hls: { name: 'HLS', url: 'https://{{username}}:{{password}}@media.example.com:9997/stream/abc/index.m3u8' },
    webrtc: { name: 'WebRTC', url: 'https://{{username}}:{{password}}@media.example.com:8889/abc' },
};

function lease(over: Record<string, unknown> = {}) {
    return {
        id: 7,
        name: 'Drone',
        channel: 'Blue',
        recording: true,
        publish: false,
        share: true,
        source_type: 'unknown',
        source_model: '',
        proxy: null,
        expiration: new Date(NOW + 3 * HOUR).toISOString(),
        stream_user: 'write7',
        stream_pass: 'wpass',
        read_user: 'read7',
        read_pass: 'rpass',
        ...over,
    };
}

const stubs = {
    CopyField: {
        props: ['label', 'modelValue'],
        template: '<div class="copy" :data-label="label" :data-value="modelValue" />'
    },
    VideoLeaseSourceType: { template: '<div />' },
};

const mounted: Array<{ unmount(): void }> = [];

async function show(stored: ReturnType<typeof lease> | undefined, props: { readOnly?: boolean; isSystemAdmin?: boolean } = {}) {
    server.GET.mockImplementation(async (path: string) => {
        if (path.endsWith('/metadata')) return { data: { protocols: PROTOCOLS } };
        return { data: stored };
    });

    const wrapper = mount(VideoLeaseModal, {
        props: { lease: (stored ?? {}) as never, ...props },
        global: { stubs }
    });
    mounted.push(wrapper);
    await flushPromises();

    return wrapper;
}

type Wrapper = Awaited<ReturnType<typeof show>>;

const fields = (wrapper: Wrapper) => wrapper.findAll('.copy').map((c) => [c.attributes('data-label'), c.attributes('data-value')]);
const button = (wrapper: Wrapper, text: string) => wrapper.findAll('button').find((b) => b.text() === text);
const expiry = (wrapper: Wrapper) => wrapper.find('[data-testid="lease-expiry"]');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    server.GET.mockReset();
    server.POST.mockReset().mockResolvedValue({ data: { id: 7 } });
    server.PATCH.mockReset().mockResolvedValue({ data: {} });
});

afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount());
    vi.useRealTimers();
});

describe('VideoLeaseModal expiry', () => {
    it('says how long is left and when that is', async () => {
        const wrapper = await show(lease());

        expect(expiry(wrapper).text()).toContain('Ends in 3 hours');
        expect(expiry(wrapper).text()).toContain('2026-06-01 15:00 UTC. Renewing keeps the same addresses');
        expect(expiry(wrapper).find('.text-green').exists()).toBe(true);
    });

    it('turns yellow in the last hour and red once expired, also while open', async () => {
        const wrapper = await show(lease({ expiration: new Date(NOW + 90 * 60 * 1000).toISOString() }));
        expect(expiry(wrapper).text()).toContain('Ends in 2 hours');

        await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(expiry(wrapper).text()).toContain('Ends in 30 minutes');
        expect(expiry(wrapper).find('.text-yellow').exists()).toBe(true);
        expect(fields(wrapper).length).toBeGreaterThan(0);

        await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(expiry(wrapper).text()).toContain('Expired 30 minutes ago');
        expect(expiry(wrapper).find('.text-red').exists()).toBe(true);
        expect(fields(wrapper)).toEqual([]);
    });

    it('offers nothing to renew on a permanent lease', async () => {
        const wrapper = await show(lease({ expiration: null }));

        expect(expiry(wrapper).text()).toContain('Permanent');
        expect(expiry(wrapper).findAll('button')).toEqual([]);
    });

    it('lets a system admin give a permanent lease an end time', async () => {
        const wrapper = await show(lease({ expiration: null }), { isSystemAdmin: true });

        await button(wrapper, 'Set end time')!.trigger('click');
        const select = wrapper.find('select[data-label="Ends after"]');
        expect(select.findAll('option').map((o) => o.text())).not.toContain('Permanent');

        await select.setValue('6 Hours');
        expect(expiry(wrapper).text()).toContain('New end: 2026-06-01 18:00 UTC');

        await button(wrapper, 'Set end time')!.trigger('click');
        await flushPromises();

        expect(server.PATCH.mock.calls[0][1].body).toEqual({ duration: 6 * 60 * 60 });
    });

    it('offers no end time on a read only permanent lease, also to a system admin', async () => {
        const wrapper = await show(lease({ expiration: null }), { isSystemAdmin: true, readOnly: true });

        expect(expiry(wrapper).findAll('button')).toEqual([]);
    });

    it('offers no Renew, and does not mention it, on a read only lease', async () => {
        const wrapper = await show(lease(), { readOnly: true });

        expect(expiry(wrapper).text()).toContain('Ends in 3 hours');
        expect(expiry(wrapper).text()).not.toContain('Renew');
    });

    it('renews by sending only the new duration, and has the list read again on Done', async () => {
        const wrapper = await show(lease());

        await button(wrapper, 'Renew')!.trigger('click');
        await wrapper.find('select[data-label="Renew for"]').setValue('12 Hours');
        expect(expiry(wrapper).text()).toContain('New end: 2026-06-02 00:00 UTC');

        await button(wrapper, 'Renew lease')!.trigger('click');
        await flushPromises();

        expect(server.PATCH).toHaveBeenCalledTimes(1);
        expect(server.PATCH.mock.calls[0][1].body).toEqual({ duration: 12 * 60 * 60 });
        expect(wrapper.emitted('refresh')).toBeUndefined();
    });

    it('lets a system admin renew as permanent', async () => {
        const wrapper = await show(lease(), { isSystemAdmin: true });

        await button(wrapper, 'Renew')!.trigger('click');
        await wrapper.find('select[data-label="Renew for"]').setValue('Permanent');
        await button(wrapper, 'Renew lease')!.trigger('click');
        await flushPromises();

        expect(server.PATCH.mock.calls[0][1].body).toEqual({ permanent: true });
    });
});

describe('VideoLeaseModal addresses', () => {
    it('keeps every address, HLS included, on the Watch tab', async () => {
        const wrapper = await show(lease());

        const labels = fields(wrapper).map(([label]) => label);
        expect(labels).toEqual(['Read Username', 'Read Password', 'RTSP', 'RTMPS', 'SRT', 'HLS', 'WebRTC']);
    });

    it('lists what to publish with, best first, with WHIP in place of the viewing page', async () => {
        const wrapper = await show(lease());
        await wrapper.find('[data-pill="publish"]').trigger('click');

        const shown = fields(wrapper);
        expect(shown.map(([label]) => label)).toEqual([
            'Write Username', 'Write Password', 'SRT', 'RTMPS', 'WebRTC (WHIP)', 'WHIP Bearer Token (OBS)', 'RTSP'
        ]);
        expect(shown).toContainEqual(['WebRTC (WHIP)', 'https://media.example.com:8889/abc/whip']);
        expect(shown).toContainEqual(['WHIP Bearer Token (OBS)', 'write7:wpass']);
        expect(shown).toContainEqual(['SRT', 'srt://media.example.com:8890?streamid=publish:abc:write7:wpass']);

        const link = wrapper.find('a[target="_blank"]');
        expect(link.attributes('href')).toBe('https://media.example.com:8889/abc/publish?video-codec=h264/90000');
    });
});

describe('VideoLeaseModal form', () => {
    it('edits without touching the expiry or the recording setting', async () => {
        const wrapper = await show(lease());
        await wrapper.find('[data-title="Edit"]').trigger('click');

        expect(wrapper.find('select[data-label="Duration"]').exists()).toBe(false);
        expect(wrapper.findAll('[data-toggle]').map((t) => t.text())).toEqual([
            'Read/Write Security', 'Show in Streams', 'Shared Lease'
        ]);

        await button(wrapper, 'Save')!.trigger('click');
        await flushPromises();

        const body = server.PATCH.mock.calls[0][1].body;
        expect(body).not.toHaveProperty('duration');
        expect(body).not.toHaveProperty('permanent');
        expect(body.recording).toBe(true);
        expect(body.channel).toBe('Blue');
    });

    it('creates a lease secured and not recording', async () => {
        const wrapper = await show(undefined);
        server.GET.mockImplementation(async (path: string) => {
            if (path.endsWith('/metadata')) return { data: { protocols: PROTOCOLS } };
            return { data: lease() };
        });

        await button(wrapper, 'Save')!.trigger('click');
        await flushPromises();

        const body = server.POST.mock.calls[0][1].body;
        expect(body.secure).toBe(true);
        expect(body.recording).toBe(false);
        expect(body.duration).toBe(16 * 60 * 60);
    });

    it('does not secure a new lease of an External Stream URL, which has no toggle for it', async () => {
        const wrapper = await show(undefined);
        await wrapper.find('[data-pill="proxy"]').trigger('click');

        await button(wrapper, 'Save')!.trigger('click');
        await flushPromises();

        expect(server.POST.mock.calls[0][1].body.secure).toBe(false);
    });
});
