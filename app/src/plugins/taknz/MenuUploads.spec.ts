/* eslint-disable vue/one-component-per-file, vue/require-default-prop */
import 'fake-indexeddb/auto';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

vi.mock('../../components/CloudTAK/util/MenuTemplate.vue', () => ({
    default: defineComponent({ render() { return h('div', this.$slots.default?.()); } }),
}));
vi.mock('../../components/CloudTAK/util/StandardItem.vue', () => ({
    default: defineComponent({ render() { return h('div', this.$slots.default?.()); } }),
}));
vi.mock('../../components/CloudTAK/UploadStatusRow.vue', () => ({
    default: defineComponent({ props: { upload: { type: Object, required: true } }, render() { return h('span', { 'data-testid': 'row' }, (this.upload as { state: string }).state); } }),
}));
vi.mock('@tak-ps/vue-tabler', () => ({
    TablerNone: defineComponent({ props: { label: String }, render() { return h('div', { 'data-testid': 'none' }, this.label); } }),
}));

import MenuUploads from './MenuUploads.vue';
import { db } from '../../database.ts';
import type { DBUpload } from '../../database.ts';

const row = (id: string, over: Partial<DBUpload> = {}): DBUpload => ({
    id, kind: 'attachment', name: `${id}.jpg`, size: 100, sha256: id.padEnd(64, '0'), mime: 'image/jpeg',
    state: 'waiting', offset: 0, attempts: 0, created: 1, updated: 1, ...over,
});

const mounted: Array<{ unmount(): void }> = [];
async function show() {
    const wrapper = mount(MenuUploads);
    mounted.push(wrapper);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return wrapper;
}

beforeEach(async () => { await db.upload.clear(); });
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('Taknz/MenuUploads', () => {
    it('says so when nothing is waiting', async () => {
        const wrapper = await show();
        expect(wrapper.find('[data-testid="none"]').text()).toBe('Nothing is waiting to be sent');
    });

    it('lists every upload with its name, newest first', async () => {
        await db.upload.bulkPut([
            row('old', { updated: 1 }),
            row('new', { updated: 3, state: 'sending' }),
            row('plan', { updated: 2, kind: 'mission-file', mime: 'application/pdf', name: 'plan.pdf', state: 'failed' }),
        ]);
        const wrapper = await show();
        const items = wrapper.findAll('[data-testid="upload-item"]');
        expect(items.map((item) => item.text())).toEqual([
            expect.stringContaining('new.jpg'),
            expect.stringContaining('plan.pdf'),
            expect.stringContaining('old.jpg'),
        ]);
        expect(wrapper.findAll('[data-testid="row"]').map((r) => r.text())).toEqual(['sending', 'failed', 'waiting']);
    });
});
