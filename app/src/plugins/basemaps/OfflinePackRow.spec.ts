import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import OfflinePackRow from './OfflinePackRow.vue';
import type { OfflinePack } from '../../utils/offline-packs.ts';

const pack: OfflinePack = {
    tileset: 'north', label: 'North Island', group: 'Islands', available: true, size: 1401908806, updated: null,
    source_date: '2026-12-01', sha256: null, tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 15, layers: [],
};

function row(props: Record<string, unknown>) {
    return mount(OfflinePackRow, { props: { pack, installed: false, waitingText: 'Waiting for Wi-Fi', ...props } });
}

describe('Basemaps/OfflinePackRow', () => {
    it('offers a download with the zoom range', async () => {
        const wrapper = row({});
        expect(wrapper.text()).toContain('North Island');
        expect(wrapper.text()).toContain('1.4 GB');
        expect(wrapper.text()).toContain('Zoom 0 to 15');
        await wrapper.find('[title="Download North Island"]').trigger('click');
        expect(wrapper.emitted('download')).toHaveLength(1);
    });

    it('shows the time the pack would take on a slow link, in the warning colour', () => {
        const wrapper = row({ slowRate: 31_250 });
        expect(wrapper.text()).toContain('about 12 h 28 min on this link');
        expect(wrapper.find('.text-warning').exists()).toBe(true);
    });

    it('shows progress, the time left, and a cancel button for a download in flight', async () => {
        const wrapper = row({ busy: { state: 'downloading', progress: 0.43, waiting: false }, secondsLeft: 540 });
        expect(wrapper.text()).toContain('603 MB of 1.4 GB, about 9 min left');
        expect(wrapper.find('[role=progressbar]').attributes('aria-valuenow')).toBe('43');
        await wrapper.find('[title="Cancel download"]').trigger('click');
        expect(wrapper.emitted('cancel')).toHaveLength(1);
    });

    it('says what a waiting download waits for, with no progress bar', () => {
        const wrapper = row({ busy: { state: 'downloading', progress: 0, waiting: true } });
        expect(wrapper.text()).toContain('Waiting for Wi-Fi');
        expect(wrapper.text()).not.toContain('Zoom');
    });

    it('says how far the check of the file has got', () => {
        expect(row({ busy: { state: 'verifying', progress: 0.5, waiting: false } }).text()).toContain('Checking the file, 50%');
    });

    it('shows the speed and what the person should know while a download goes on', () => {
        const fast = row({ busy: { state: 'downloading', progress: 0.5, waiting: false, speed: 11_000_000 }, secondsLeft: 70 });
        expect(fast.text()).toContain('701 MB of 1.4 GB, 11 MB/s, about 1 min left');
        const stalled = row({ busy: { state: 'downloading', progress: 0.1, waiting: false, note: 'The download may have stopped. Cancel and try again if it does not continue.' } });
        expect(stalled.text()).toContain('140 MB of 1.4 GB. The download may have stopped.');
    });

    it('shows why a download failed and offers to try again', async () => {
        const wrapper = row({ busy: { state: 'failed', progress: 0, waiting: false, message: 'The file does not match its checksum' } });
        expect(wrapper.text()).toContain('The file does not match its checksum');
        await wrapper.find('[title="Try again"]').trigger('click');
        expect(wrapper.emitted('download')).toHaveLength(1);
    });

    it('shows an installed pack with its badge and no download button', () => {
        const wrapper = row({ installed: true });
        expect(wrapper.text()).toContain('Installed Dec 2026');
        expect(wrapper.text()).toContain('Offline');
        expect(wrapper.find('[title="Download North Island"]').exists()).toBe(false);
    });

    it('offers an update when a newer source date is published', async () => {
        const wrapper = row({ installed: true, installedDate: '2026-11-01' });
        expect(wrapper.text()).toContain('Installed Nov 2026. Update from Dec 2026 available');
        expect(wrapper.find('.text-warning').exists()).toBe(true);
        await wrapper.find('[title="Update North Island"]').trigger('click');
        expect(wrapper.emitted('update')).toHaveLength(1);
    });

    it('offers no update when the pack on the device is current', () => {
        const wrapper = row({ installed: true, installedDate: '2026-12-01' });
        expect(wrapper.text()).toContain('Installed Dec 2026');
        expect(wrapper.text()).not.toContain('Update');
        expect(wrapper.find('[title="Update North Island"]').exists()).toBe(false);
    });

    it('shows the progress of an update with the pack still in use, and a cancel button', async () => {
        const wrapper = row({ installed: true, installedDate: '2026-11-01', busy: { state: 'downloading', progress: 0.5, waiting: false } });
        expect(wrapper.text()).toContain('701 MB of 1.4 GB');
        expect(wrapper.find('[title="Update North Island"]').exists()).toBe(false);
        await wrapper.find('[title="Cancel download"]').trigger('click');
        expect(wrapper.emitted('cancel')).toHaveLength(1);
    });
});
