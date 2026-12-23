import 'fake-indexeddb/auto';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.hoisted(() => vi.fn());
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));

import UploadsChip from './UploadsChip.vue';
import { db } from '../../database.ts';
import type { DBUpload } from '../../database.ts';

const row = (id: string, over: Partial<DBUpload> = {}): DBUpload => ({
    id, kind: 'attachment', name: `${id}.jpg`, size: 100, sha256: id.padEnd(64, '0'), mime: 'image/jpeg',
    state: 'waiting', offset: 0, attempts: 0, created: 1, updated: 1, ...over,
});

const mounted: Array<{ unmount(): void }> = [];
async function show() {
    const wrapper = mount(UploadsChip);
    mounted.push(wrapper);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return wrapper;
}

beforeEach(async () => {
    push.mockReset();
    await db.upload.clear();
});
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('CloudTAK/UploadsChip', () => {
    it('is not there when nothing waits', async () => {
        await db.upload.put(row('a', { state: 'sent' }));
        const wrapper = await show();
        expect(wrapper.find('button').exists()).toBe(false);
    });

    it('counts what waits and what is being sent', async () => {
        await db.upload.bulkPut([row('a'), row('b', { state: 'held' }), row('c', { state: 'sent' })]);
        const wrapper = await show();
        expect(wrapper.find('button').text()).toBe('2 uploads waiting');
        await db.upload.put(row('d', { state: 'sending' }));
        await vi.waitFor(() => expect(wrapper.find('button').text()).toBe('3 uploads sending'));
    });

    it('says so for one', async () => {
        await db.upload.put(row('a'));
        const wrapper = await show();
        expect(wrapper.find('button').text()).toBe('1 upload waiting');
    });

    it('stays when everything left was refused, so the person can see it', async () => {
        await db.upload.put(row('a', { state: 'failed', error: 'no' }));
        const wrapper = await show();
        expect(wrapper.find('button').text()).toBe('1 upload refused');
        expect(wrapper.find('button').classes()).toContain('uploads-chip--failed');
    });

    it('opens the Uploads list', async () => {
        await db.upload.put(row('a'));
        const wrapper = await show();
        await wrapper.find('button').trigger('click');
        expect(push).toHaveBeenCalledWith('/menu/uploads');
    });
});
