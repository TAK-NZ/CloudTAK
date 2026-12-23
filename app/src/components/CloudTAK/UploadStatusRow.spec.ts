import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DBUpload } from '../../database.ts';

const worker = vi.hoisted(() => ({
    sync: { resumeUploads: vi.fn(), retryUpload: vi.fn(async () => undefined), removeUpload: vi.fn(async () => undefined) },
    db: { get: vi.fn() },
}));
const map = vi.hoisted(() => ({ isOnline: true }));
vi.mock('../../stores/map.ts', () => ({ useMapStore: () => ({ worker, get isOnline() { return map.isOnline; } }) }));
vi.mock('../../utils/time-settings.ts', () => ({ useFormatTime: () => () => '17:58' }));

import UploadStatusRow from './UploadStatusRow.vue';

const row = (over: Partial<DBUpload> = {}): DBUpload => ({
    id: 'u1', kind: 'attachment', name: 'a.jpg', size: 100_000, sha256: 'a'.repeat(64), mime: 'image/jpeg', feature: 'f1',
    state: 'waiting', offset: 0, attempts: 0, created: 1, updated: 1, ...over,
});

const mounted: Array<{ unmount(): void }> = [];
function show(upload: DBUpload) {
    const wrapper = mount(UploadStatusRow, { props: { upload } });
    mounted.push(wrapper);
    return wrapper;
}

beforeEach(() => {
    map.isOnline = true;
    worker.sync.resumeUploads.mockReset();
    worker.sync.retryUpload.mockClear();
    worker.sync.removeUpload.mockClear();
    worker.db.get.mockReset();
});
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('CloudTAK/UploadStatusRow', () => {
    it('shows progress while it sends and offers only to remove it', () => {
        const wrapper = show(row({ state: 'sending', offset: 62_000 }));
        expect(wrapper.find('[data-testid="upload-text"]').text()).toBe('Sending, 62% (62 KB of 100 KB)');
        expect(wrapper.find('.progress-bar').attributes('style')).toContain('62%');
        expect(wrapper.find('[data-testid="upload-send-now"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="upload-remove"]').exists()).toBe(true);
    });

    it('sends now when asked, and cannot without a connection', async () => {
        const wrapper = show(row());
        await wrapper.find('[data-testid="upload-send-now"]').trigger('click');
        expect(worker.sync.resumeUploads).toHaveBeenCalledTimes(1);

        map.isOnline = false;
        const offline = show(row());
        expect(offline.find('[data-testid="upload-send-now"]').attributes('disabled')).toBeDefined();
    });

    it('lets a file that waits for Wi-Fi go when asked', async () => {
        const wrapper = show(row({ state: 'held', held: 'wifi', kind: 'mission-file', feature: undefined, size: 18_000_000 }));
        expect(wrapper.find('[data-testid="upload-text"]').text()).toBe('Waiting for Wi-Fi · 18 MB');
        await wrapper.find('[data-testid="upload-send-now"]').trigger('click');
        expect(worker.sync.retryUpload).toHaveBeenCalledWith('u1');
        expect(worker.sync.resumeUploads).not.toHaveBeenCalled();
    });

    it('says why it was refused and offers Retry and Remove', async () => {
        const wrapper = show(row({ state: 'failed', error: 'Files can be at most 100 MB' }));
        expect(wrapper.find('[data-testid="upload-text"]').text()).toBe('Refused: Files can be at most 100 MB');
        await wrapper.find('[data-testid="upload-retry"]').trigger('click');
        expect(worker.sync.retryUpload).toHaveBeenCalledWith('u1');
    });

    it('takes a photo off its marker when it is removed', async () => {
        const update = vi.fn(async () => true);
        const cot = { properties: { attachments: ['a'.repeat(64), 'c'.repeat(64)] }, update };
        worker.db.get.mockResolvedValue(cot);
        const wrapper = show(row());
        await wrapper.find('[data-testid="upload-remove"]').trigger('click');
        await flushPromises();
        expect(worker.sync.removeUpload).toHaveBeenCalledWith('u1');
        expect(cot.properties.attachments).toEqual(['c'.repeat(64)]);
        expect(update).toHaveBeenCalledWith({});
    });

    it('leaves the marker alone when what is removed is not a photo of one', async () => {
        const wrapper = show(row({ kind: 'mission-file', feature: undefined }));
        expect(wrapper.find('[data-testid="upload-remove"]').text()).toBe('Remove');
        await wrapper.find('[data-testid="upload-remove"]').trigger('click');
        await flushPromises();
        expect(worker.sync.removeUpload).toHaveBeenCalledWith('u1');
        expect(worker.db.get).not.toHaveBeenCalled();
    });

    it('has nothing to do for something that was sent', () => {
        const wrapper = show(row({ state: 'sent', sent: 5 }));
        expect(wrapper.find('[data-testid="upload-text"]').text()).toBe('Sent 17:58');
        expect(wrapper.find('button').exists()).toBe(false);
    });
});
