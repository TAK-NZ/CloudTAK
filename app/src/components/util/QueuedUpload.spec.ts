/* eslint-disable vue/one-component-per-file, vue/require-default-prop */
import 'fake-indexeddb/auto';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

const enqueue = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const map = vi.hoisted(() => ({ isLowData: false }));
const unmetered = vi.hoisted(() => ({ on: false }));
vi.mock('../../base/upload-outbox.ts', () => ({ default: { enqueue } }));
vi.mock('../../stores/map.ts', () => ({ useMapStore: () => ({ get isLowData() { return map.isLowData; }, worker: { sync: { pushUploads: push } } }) }));
vi.mock('../../stores/modules/held-uploads.ts', () => ({ onUnmeteredLink: async () => unmetered.on }));
vi.mock('@tak-ps/vue-tabler', () => ({
    TablerLoading: defineComponent({ props: { desc: String }, render() { return h('div', { 'data-testid': 'loading' }, this.desc); } }),
    TablerInlineAlert: defineComponent({ props: { description: String }, render() { return h('div', { 'data-testid': 'problem' }, this.description); } }),
    TablerModal: defineComponent({ render() { return h('div', this.$slots.default?.()); } }),
}));

import QueuedUpload from './QueuedUpload.vue';
import { db } from '../../database.ts';
import { UPLOAD_RATE_KEY } from '../../utils/upload-queue.ts';

const mounted: Array<{ unmount(): void }> = [];

function open(props: Record<string, unknown> = {}) {
    const wrapper = mount(QueuedUpload, { props: { kind: 'mission-file', mission: 'guid-1', missionToken: 'tok', ...props } });
    mounted.push(wrapper);
    return wrapper;
}

async function pick(wrapper: ReturnType<typeof open>, file: File) {
    const input = wrapper.find('[data-testid="file"]');
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true });
    await input.trigger('change');
    await flushPromises();
}

const file = (bytes: number, name = 'plan.pdf') => {
    const f = new File([new Uint8Array(1)], name, { type: 'application/pdf' });
    Object.defineProperty(f, 'size', { value: bytes });
    return f;
};

beforeEach(async () => {
    map.isLowData = false;
    unmetered.on = false;
    enqueue.mockReset();
    enqueue.mockImplementation(async (_file: File, source: Record<string, unknown>) => ({ id: 'u1', ...source }));
    push.mockReset();
    await db.kv.clear();
});
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('components/util/QueuedUpload', () => {
    it('keeps the file for the Data Sync with its token, starts the queue and says it is done', async () => {
        const wrapper = open();
        const f = file(500_000);
        await pick(wrapper, f);
        expect(enqueue).toHaveBeenCalledWith(f, expect.objectContaining({ kind: 'mission-file', name: 'plan.pdf', mission: 'guid-1', missionToken: 'tok', hold: undefined }));
        expect(push).toHaveBeenCalledTimes(1);
        expect(wrapper.emitted('done')?.[0][0]).toMatchObject({ id: 'u1' });
    });

    it('refuses a file larger than the server takes, before saving anything', async () => {
        const wrapper = open();
        await pick(wrapper, file(150_000_000, 'huge.zip'));
        expect(enqueue).not.toHaveBeenCalled();
        expect(wrapper.find('[data-testid="problem"]').text()).toContain('huge.zip is 150 MB');
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it('does not ask about a large file when the link is not constrained', async () => {
        const wrapper = open();
        await pick(wrapper, file(18_000_000));
        expect(wrapper.find('[data-testid="confirm-title"]').exists()).toBe(false);
        expect(enqueue).toHaveBeenCalledTimes(1);
    });

    it('does not ask about a small file on a constrained link', async () => {
        map.isLowData = true;
        const wrapper = open();
        await pick(wrapper, file(200_000));
        expect(wrapper.find('[data-testid="confirm-title"]').exists()).toBe(false);
        expect(enqueue).toHaveBeenCalledTimes(1);
    });

    it('asks about a large file on a constrained link, with the size and the time it would take', async () => {
        map.isLowData = true;
        await db.kv.put({ key: UPLOAD_RATE_KEY, value: '3750' });
        const wrapper = open();
        await pick(wrapper, file(18_000_000));
        expect(wrapper.find('[data-testid="confirm-title"]').text()).toBe('Send 18 MB on a constrained link?');
        expect(wrapper.text()).toContain('about 80 minutes');
        expect(enqueue).not.toHaveBeenCalled();
    });

    it('says only what it costs when no speed is known', async () => {
        map.isLowData = true;
        const wrapper = open();
        await pick(wrapper, file(18_000_000));
        expect(wrapper.text()).toContain('It will use 18 MB of data.');
        expect(wrapper.text()).not.toContain('about');
    });

    it('sends at once on Send now', async () => {
        map.isLowData = true;
        const wrapper = open();
        await pick(wrapper, file(18_000_000));
        await wrapper.find('[data-testid="confirm-now"]').trigger('click');
        await flushPromises();
        expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ hold: undefined }));
        expect(wrapper.emitted('done')).toHaveLength(1);
    });

    it('leaves the file for Wi-Fi on Wait for Wi-Fi', async () => {
        map.isLowData = true;
        const wrapper = open();
        await pick(wrapper, file(18_000_000));
        await wrapper.find('[data-testid="confirm-wifi"]').trigger('click');
        await flushPromises();
        expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ hold: 'wifi' }));
    });

    it('does not make the file wait when it is on Wi-Fi already', async () => {
        map.isLowData = true;
        unmetered.on = true;
        const wrapper = open();
        await pick(wrapper, file(18_000_000));
        await wrapper.find('[data-testid="confirm-wifi"]').trigger('click');
        await flushPromises();
        expect(enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ hold: undefined }));
    });

    it('saves nothing when the question is closed', async () => {
        map.isLowData = true;
        const wrapper = open();
        await pick(wrapper, file(18_000_000));
        await wrapper.find('button.btn-link').trigger('click');
        expect(enqueue).not.toHaveBeenCalled();
        expect(wrapper.find('[data-testid="confirm-title"]').exists()).toBe(false);
    });

    it('shows why a file could not be kept on the device', async () => {
        enqueue.mockRejectedValue(new Error('The device is full'));
        const wrapper = open();
        await pick(wrapper, file(500_000));
        expect(wrapper.find('[data-testid="problem"]').text()).toBe('The device is full');
        expect(wrapper.emitted('error')?.[0][0]).toMatchObject({ message: 'The device is full' });
        expect(wrapper.emitted('done')).toBeUndefined();
    });

    it('cancels', async () => {
        const wrapper = open();
        await wrapper.find('button.btn-secondary').trigger('click');
        expect(wrapper.emitted('cancel')).toHaveLength(1);
    });
});
