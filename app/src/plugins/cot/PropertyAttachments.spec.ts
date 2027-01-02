/* eslint-disable vue/one-component-per-file, vue/require-default-prop */
import 'fake-indexeddb/auto';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

const GET = vi.hoisted(() => vi.fn());
const removeUpload = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../std.ts', () => ({
    server: { GET: (...args: unknown[]) => GET(...args) },
    std: vi.fn(),
    stdurl: (path: string) => new URL(path, 'https://tak.example.com'),
}));
// Stands in for the component that requests server images with the session token in a header
vi.mock('../../components/CloudTAK/util/AuthImage.vue', () => ({
    default: defineComponent({ props: { src: { type: String, required: true } }, render() { return h('img', { 'data-auth': 'true', src: this.src }); } }),
}));
vi.mock('../../stores/float.ts', () => ({ useFloatStore: () => ({ addAttachment: vi.fn() }) }));
vi.mock('../../stores/map.ts', () => ({ useMapStore: () => ({ worker: { sync: { removeUpload } }, isOnline: true }) }));
vi.mock('../../base/upload-outbox.ts', () => ({ default: { blob: vi.fn(async () => new Blob(['x'], { type: 'image/jpeg' })) } }));
vi.mock('../../components/util/Upload.vue', () => ({ default: defineComponent({ render() { return h('div'); } }) }));
vi.mock('../../components/CloudTAK/UploadStatusRow.vue', () => ({
    default: defineComponent({ props: { upload: { type: Object, required: true } }, render() { return h('div', { 'data-testid': 'status' }, (this.upload as { name: string }).name); } }),
}));
vi.mock('../../components/CloudTAK/util/PropertySection.vue', () => ({ default: defineComponent({ render() { return h('div', this.$slots.default?.()); } }) }));
vi.mock('@tak-ps/vue-tabler', () => {
    const stub = defineComponent({ render() { return h('div', this.$slots.default?.()); } });
    const alert = defineComponent({ props: { description: String }, render() { return h('div', this.description); } });
    const remove = defineComponent({ emits: ['delete'], render() { return h('button', { 'data-testid': 'delete', onClick: () => this.$emit('delete') }); } });
    return { TablerButton: stub, TablerIconButton: stub, TablerInlineAlert: alert, TablerLoading: stub, TablerDelete: remove };
});

import PropertyAttachments from './PropertyAttachments.vue';
import { db } from '../../database.ts';
import type { DBUpload } from '../../database.ts';

const HASH = 'a'.repeat(64);
const upload = (over: Partial<DBUpload> = {}): DBUpload => ({
    id: 'u1', kind: 'attachment', name: 'QuickPic-1.jpg', size: 100_000, sha256: HASH, mime: 'image/jpeg', feature: 'f1',
    state: 'waiting', offset: 0, attempts: 0, created: 1, updated: 1, ...over,
});

const mounted: Array<{ unmount(): void }> = [];
async function show(modelValue: string[]) {
    const wrapper = mount(PropertyAttachments, { props: { modelValue } });
    mounted.push(wrapper);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return wrapper;
}

beforeEach(async () => {
    GET.mockReset();
    GET.mockResolvedValue({ data: { total: 0, items: [] } });
    removeUpload.mockClear();
    await Promise.all([db.upload.clear(), db.upload_block.clear()]);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:local', revokeObjectURL: () => undefined }));
});
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('plugins/cot/PropertyAttachments, photos that are not sent yet', () => {
    it('keeps a photo the server does not have yet, shows it from the device and says where it is', async () => {
        await db.upload.put(upload());
        const wrapper = await show([HASH]);

        // The marker keeps the hash: the list follows the server, so without this it would drop the photo
        expect(wrapper.emitted('update:modelValue')).toBeUndefined();
        expect(wrapper.find('img').attributes('src')).toBe('blob:local');
        // A local preview is not requested from the server, which the apps and the security policy would refuse
        expect(wrapper.find('img').attributes('data-auth')).toBeUndefined();
        expect(wrapper.find('[data-testid="attachments-waiting"] [data-testid="status"]').text()).toBe('QuickPic-1.jpg');
    });

    it('shows photos that are on the device when the server cannot be reached', async () => {
        GET.mockRejectedValue(new Error('Unable to reach the server'));
        await db.upload.put(upload());
        const wrapper = await show([HASH]);
        expect(wrapper.find('img').attributes('src')).toBe('blob:local');
        expect(wrapper.text()).not.toContain('Unable to reach the server');
        expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    });

    it('says the server cannot be reached, and keeps every hash, when only some photos are on the device', async () => {
        GET.mockRejectedValue(new Error('Unable to reach the server'));
        await db.upload.put(upload());
        const wrapper = await show([HASH, 'c'.repeat(64)]);
        expect(wrapper.text()).toContain('Unable to reach the server');
        expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    });

    it('keeps a hash the server does not have yet, which may be someone else\'s photo on its way', async () => {
        const wrapper = await show([HASH]);
        expect(wrapper.emitted('update:modelValue')).toBeUndefined();
        expect(wrapper.find('[data-testid="attachments-missing"]').text()).toBe('1 file is not on the server yet. Looking again.');
    });

    it('looks again, and shows the photo once the server has it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const wrapper = mount(PropertyAttachments, { props: { modelValue: [HASH] } });
            mounted.push(wrapper);
            await vi.advanceTimersByTimeAsync(100);
            await flushPromises();
            expect(wrapper.find('img').exists()).toBe(false);
            GET.mockResolvedValue({ data: { total: 1, items: [{ hash: HASH, ext: '.jpg', name: 'x.jpg', size: 10, created: '2026-12-23T00:00:00Z' }] } });
            await vi.advanceTimersByTimeAsync(31_000);
            await flushPromises();
            expect(wrapper.find('img').attributes('src')).toContain(`/api/attachment/${HASH}`);
            expect(wrapper.find('[data-testid="attachments-missing"]').exists()).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('shows the photo from the server once it is there, and no state row', async () => {
        GET.mockResolvedValue({ data: { total: 1, items: [{ hash: HASH, ext: '.jpg', name: 'QuickPic-1.jpg', size: 100_000, created: '2026-12-23T00:00:00Z' }] } });
        await db.upload.put(upload({ state: 'sent', sent: 5 }));
        const wrapper = await show([HASH]);
        expect(wrapper.find('img').attributes('src')).toContain(`/api/attachment/${HASH}`);
        expect(wrapper.find('img').attributes('data-auth')).toBe('true');
        expect(wrapper.find('[data-testid="attachments-waiting"]').exists()).toBe(false);
    });

    it('reloads from the server when the upload finishes', async () => {
        await db.upload.put(upload({ state: 'sending', offset: 50_000 }));
        const wrapper = await show([HASH]);
        const before = GET.mock.calls.length;

        GET.mockResolvedValue({ data: { total: 1, items: [{ hash: HASH, ext: '.jpg', name: 'QuickPic-1.jpg', size: 100_000, created: '2026-12-23T00:00:00Z' }] } });
        await db.upload.update('u1', { state: 'sent', sent: 5, offset: 100_000 });
        await vi.waitFor(() => expect(GET.mock.calls.length).toBeGreaterThan(before));
        await vi.waitFor(() => expect(wrapper.find('img').attributes('src')).toContain(`/api/attachment/${HASH}`));
    });

    it('writes a removal back to the marker, and stops the upload of a photo that is removed before it is sent', async () => {
        GET.mockResolvedValue({ data: { total: 1, items: [{ hash: HASH, ext: '.jpg', name: 'x.jpg', size: 10, created: '2026-12-23T00:00:00Z' }] } });
        const wrapper = await show([HASH]);
        await wrapper.find('[data-testid="delete"]').trigger('click');
        await flushPromises();
        expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([[]]);
        expect(removeUpload).not.toHaveBeenCalled();

        await db.upload.put(upload());
        GET.mockResolvedValue({ data: { total: 0, items: [] } });
        const queued = await show([HASH]);
        await queued.find('[data-testid="delete"]').trigger('click');
        await flushPromises();
        expect(removeUpload).toHaveBeenCalledWith('u1');
        expect(queued.emitted('update:modelValue')?.at(-1)).toEqual([[]]);
    });

    it('does not bring back a file removed elsewhere while the list was being fetched', async () => {
        const other = 'b'.repeat(64);
        const item = (hash: string) => ({ hash, ext: '.pdf', name: 'x.pdf', size: 10, created: '2026-12-23T00:00:00Z' });
        const answers: Array<(value: unknown) => void> = [];
        GET.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));

        const wrapper = mount(PropertyAttachments, { props: { modelValue: [HASH, other] } });
        mounted.push(wrapper);
        await flushPromises();
        await wrapper.setProps({ modelValue: [HASH] });
        await flushPromises();

        answers[0]({ data: { total: 2, items: [item(HASH), item(other)] } });
        await flushPromises();
        answers[1]({ data: { total: 1, items: [item(HASH)] } });
        await flushPromises();

        expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    });
});
