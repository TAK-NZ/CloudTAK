/* eslint-disable vue/one-component-per-file, vue/require-default-prop */
import 'fake-indexeddb/auto';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@capacitor/preferences', () => ({ Preferences: { get: vi.fn(async () => ({ value: 'token' })) } }));
vi.mock('../../std.ts', () => ({ server: { POST: vi.fn() }, stdurl: (path: string) => new URL(path, 'https://tak.example.com') }));
vi.mock('../../stores/float.ts', () => ({ useFloatStore: () => ({}) }));
vi.mock('../../stores/map.ts', () => ({ useMapStore: () => ({ isOnline: true, worker: {} }) }));
vi.mock('../../utils/map-crosshair.ts', () => ({ showCrosshair: vi.fn() }));
vi.mock('../../utils/photo-location.ts', () => ({ photoLocation: vi.fn(), mayHavePhotoLocation: () => false }));
vi.mock('../../components/util/Time.vue', () => ({ default: defineComponent({ render() { return h('span'); } }) }));
vi.mock('../../components/CloudTAK/util/MenuTemplate.vue', () => ({
    default: defineComponent({ render() { return h('div', [this.$slots.buttons?.(), this.$slots.default?.()]); } }),
}));
vi.mock('../../components/CloudTAK/util/StandardItem.vue', () => ({ default: defineComponent({ render() { return h('div', this.$slots.default?.()); } }) }));
vi.mock('../../components/CloudTAK/UploadStatusRow.vue', () => ({
    default: defineComponent({ props: { upload: { type: Object, required: true } }, render() { return h('span', { 'data-testid': 'row' }, (this.upload as { name: string }).name); } }),
}));
vi.mock('../../components/util/QueuedUpload.vue', () => ({
    default: defineComponent({
        props: { kind: String, mission: String, missionToken: String },
        emits: ['done', 'cancel', 'error'],
        render() { return h('button', { 'data-testid': 'picker', onClick: () => this.$emit('done') }, `${this.kind} ${this.mission} ${this.missionToken}`); },
    }),
}));
vi.mock('@tak-ps/vue-tabler', () => {
    const stub = defineComponent({ render() { return h('div', this.$slots.default?.()); } });
    return {
        TablerIconButton: defineComponent({ render() { return h('button', { 'data-testid': 'add' }, this.$slots.default?.()); } }),
        TablerLoading: stub, TablerAlert: stub, TablerDelete: stub, TablerPillGroup: stub,
        TablerNone: defineComponent({ props: { label: String }, render() { return h('div', { 'data-testid': 'none' }, this.label); } }),
    };
});

import MissionContents from './MissionContents.vue';
import { db } from '../../database.ts';
import type { DBUpload } from '../../database.ts';

const fetch = vi.fn(async () => undefined);
const subscription = {
    guid: 'guid-1',
    missiontoken: 'tok-1',
    role: { permissions: ['MISSION_WRITE'] },
    fetch,
    contents: { list: async () => [], delete: vi.fn(), download: vi.fn() },
    feature: { list: async () => [] },
};

const row = (id: string, over: Partial<DBUpload> = {}): DBUpload => ({
    id, kind: 'mission-file', name: `${id}.pdf`, size: 100, sha256: id.padEnd(64, '0'), mime: 'application/pdf', mission: 'guid-1',
    state: 'waiting', offset: 0, attempts: 0, created: 1, updated: 1, ...over,
});

const mounted: Array<{ unmount(): void }> = [];
async function show(overrides: Record<string, unknown> = {}) {
    const wrapper = mount(MissionContents, { props: { subscription: { ...subscription, ...overrides } as never } });
    mounted.push(wrapper);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return wrapper;
}

beforeEach(async () => {
    fetch.mockClear();
    await db.upload.clear();
});
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('Missions/MissionContents, files that are not sent yet', () => {
    it('lists the files of this Data Sync that wait to be sent, and not those of another or those sent', async () => {
        await db.upload.bulkPut([
            row('plan'),
            row('other', { mission: 'guid-2' }),
            row('done', { state: 'sent', sent: 5 }),
            row('photo', { kind: 'attachment' }),
        ]);
        const wrapper = await show();
        expect(wrapper.find('[data-testid="mission-uploads"]').text()).toContain('Waiting to be sent');
        expect(wrapper.findAll('[data-testid="row"]').map((r) => r.text())).toEqual(['plan.pdf']);
    });

    it('shows nothing extra when nothing waits', async () => {
        const wrapper = await show();
        expect(wrapper.find('[data-testid="mission-uploads"]').exists()).toBe(false);
    });

    it('opens the picker for the Data Sync with its token, and closes it once the file is queued', async () => {
        const wrapper = await show();
        await wrapper.find('[data-testid="add"]').trigger('click');
        expect(wrapper.find('[data-testid="picker"]').text()).toBe('mission-file guid-1 tok-1');
        await wrapper.find('[data-testid="picker"]').trigger('click');
        expect(wrapper.find('[data-testid="picker"]').exists()).toBe(false);
        // The file is not in the Data Sync yet
        expect(fetch).not.toHaveBeenCalled();
    });

    it('reads the Data Sync again when one of its files has been sent', async () => {
        await db.upload.put(row('plan', { state: 'sending', offset: 50 }));
        await show();
        expect(fetch).not.toHaveBeenCalled();
        await db.upload.update('plan', { state: 'sent', sent: 5, offset: 100 });
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    });

    it('does not read it again for a file of another Data Sync', async () => {
        await db.upload.put(row('other', { mission: 'guid-2', state: 'sending' }));
        await show();
        await db.upload.update('other', { state: 'sent', sent: 5 });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(fetch).not.toHaveBeenCalled();
    });
});
