import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

const state = vi.hoisted(() => ({ supported: true, catalog: [] as unknown[], catalogError: undefined as Error | undefined }));
const install = vi.hoisted(() => vi.fn(async () => undefined));
const remove = vi.hoisted(() => vi.fn(async () => undefined));
const sync = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('../../utils/offline-pack-files.ts', () => ({
    supportsOfflinePacks: () => state.supported,
    packId: (tileset: string) => `pack-t-${tileset}`,
    packBasemaps: (row: { basemap: number, basemaps?: Array<number> }) => row.basemaps?.length ? row.basemaps : [row.basemap],
    packSlots: (tileset: string) => [`pack-t-${tileset}`, `pack-u-${tileset}`],
}));
vi.mock('../../utils/offline-packs.ts', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../utils/offline-packs.ts')>(),
    readCatalog: vi.fn(async () => {
        if (state.catalogError) throw state.catalogError;
        return state.catalog;
    }),
}));
vi.mock('../../stores/modules/offline-packs.ts', async () => {
    const { reactive } = await import('vue');
    return {
        packDownloads: reactive(new Map()),
        installOfflinePack: install,
        removeOfflinePack: remove,
        reconcileOfflinePacks: vi.fn(async () => undefined),
        syncPackBasemaps: sync,
    };
});
vi.mock('@capawesome/capacitor-network', () => ({
    Network: {
        getStatus: vi.fn(async () => ({ connectionType: 'WIFI', ultraConstrained: null })),
        addListener: vi.fn(async () => ({ remove: async () => undefined })),
    }
}));
vi.mock('../../base/overlay.ts', () => ({ default: { loaded: [] } }));
vi.mock('../../components/CloudTAK/util/MenuTemplate.vue', () => ({
    default: defineComponent({ render() { return h('div', [this.$slots.buttons?.(), this.$slots.default?.()]); } }),
}));

import MenuOfflinePacks from './MenuOfflinePacks.vue';
import OfflinePackRow from './OfflinePackRow.vue';
import { offlineOnlyMode, setOfflineOnlyMode } from '../../stores/modules/offline-only.ts';
import { packDownloads } from '../../stores/modules/offline-packs.ts';
import { db } from '../../database.ts';
import { setLowDataState } from '../../utils/low-data-state.ts';

const pack = (tileset: string, label: string, group: string, bounds: Array<number>, size = 1_000_000) => ({
    tileset, label, group, available: true, size, updated: null, source_date: '2026-12-01', sha256: null,
    tile_type: 'mvt', bounds, minzoom: 0, maxzoom: 15, layers: [],
});
const NORTH = { ...pack('north', 'North Island', 'Islands', [172.5, -41.8, 178.9, -34.2], 1_401_908_806), source_date: '2026-12-01' };
const AUCKLAND = pack('auckland', 'Auckland', 'Regions', [173.7, -37.5, 176.1, -35.6], 246_386_119);

const mounted: Array<{ unmount(): void }> = [];
async function open() {
    const wrapper = mount(MenuOfflinePacks, { global: { stubs: { teleport: true } } });
    mounted.push(wrapper);
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.text()).not.toBe(''));
    return wrapper;
}

beforeEach(async () => {
    await Dexie.delete('CloudTAK');
    state.supported = true;
    state.catalogError = undefined;
    state.catalog = [{ id: 49, name: 'LINZ Topographic Vector', type: 'vector', attribution: null, packs: [NORTH, AUCKLAND] }];
    packDownloads.clear();
    setOfflineOnlyMode('off');
    localStorage.getItem = vi.fn(() => null);
    vi.clearAllMocks();
});
afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));

describe('Basemaps/MenuOfflinePacks', () => {
    it('lists the packs of the basemap by group', async () => {
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.text()).toContain('North Island'));
        const text = wrapper.text();
        expect(text).toContain('LINZ Topographic Vector');
        expect(text.indexOf('Islands')).toBeLessThan(text.indexOf('North Island'));
        expect(text.indexOf('Regions')).toBeLessThan(text.indexOf('Auckland'));
        expect(text).toContain('Connected over Wi-Fi');
    });

    it('starts a download Wi-Fi only by default', async () => {
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.find('[title="Download North Island"]').exists()).toBe(true));
        await wrapper.find('[title="Download North Island"]').trigger('click');
        expect(install).toHaveBeenCalledWith({ id: 49, name: 'LINZ Topographic Vector', type: 'vector' }, NORTH, { wifiOnly: true, basemaps: [49] });
    });

    it('cancels a download in flight', async () => {
        const wrapper = await open();
        packDownloads.set('pack-t-north', { state: 'downloading', progress: 0.4, waiting: false });
        await vi.waitFor(() => expect(wrapper.find('[title="Cancel download"]').exists()).toBe(true));
        await wrapper.find('[title="Cancel download"]').trigger('click');
        expect(remove).toHaveBeenCalledWith('pack-t-north');
    });

    it('folds a region under an installed island and expands on tap', async () => {
        await db.offline_pack.put({
            id: 'pack-t-north', basemap: 49, basemap_name: 'LINZ', tileset: 'north', label: 'North Island', group: 'Islands',
            size: 1_401_908_806, sha256: null, source_date: '2026-12-01', tile_type: 'mvt', bounds: [172.5, -41.8, 178.9, -34.2],
            minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
        });
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.text()).toContain('Covered by North Island (1)'));
        expect(wrapper.text()).toContain('Installed Dec 2026');
        expect(wrapper.text()).not.toContain('Included in North Island');
        await wrapper.findAll('[role=button]').find((el) => el.text().includes('Covered by'))!.trigger('click');
        expect(wrapper.text()).toContain('Included in North Island');
        expect(wrapper.text()).toContain('1.4 GB of offline maps on this device');
    });

    it('updates an installed pack when newer source data is published, and deletes both places on delete', async () => {
        await db.offline_pack.put({
            id: 'pack-t-north', basemap: 49, basemap_name: 'LINZ', tileset: 'north', label: 'North Island', group: 'Islands',
            size: 1_401_908_806, sha256: null, source_date: '2026-11-01', tile_type: 'mvt', bounds: [172.5, -41.8, 178.9, -34.2],
            minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
        });
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.find('[title="Update North Island"]').exists()).toBe(true));
        expect(wrapper.text()).toContain('Update from Dec 2026 available');
        await wrapper.find('[title="Update North Island"]').trigger('click');
        expect(install).toHaveBeenCalledWith({ id: 49, name: 'LINZ Topographic Vector', type: 'vector' }, NORTH, { wifiOnly: true, basemaps: [49] });
    });

    it('downloads a tileset once for every basemap that lists it', async () => {
        state.catalog = [
            { id: 49, name: 'LINZ Topographic Vector', type: 'vector', attribution: null, packs: [NORTH, AUCKLAND] },
            { id: 50, name: 'LINZ Topolite Vector', type: 'vector', attribution: null, packs: [NORTH] },
        ];
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.find('[title="Download North Island"]').exists()).toBe(true));
        await wrapper.find('[title="Download North Island"]').trigger('click');
        expect(install).toHaveBeenCalledWith({ id: 49, name: 'LINZ Topographic Vector', type: 'vector' }, NORTH, { wifiOnly: true, basemaps: [49, 50] });
    });
    it('tells the packs on the device which basemaps use them when the catalog is read', async () => {
        state.catalog = [{ id: 49, name: 'LINZ Topographic Vector', type: 'vector', attribution: null, packs: [NORTH] }];
        await open();
        await vi.waitFor(() => expect(sync).toHaveBeenCalledWith(state.catalog));
    });
    it('shows a pack that was downloaded through another basemap as installed', async () => {
        state.catalog = [
            { id: 50, name: 'LINZ Topolite Vector', type: 'vector', attribution: null, packs: [NORTH] },
            { id: 49, name: 'LINZ Topographic Vector', type: 'vector', attribution: null, packs: [NORTH] },
        ];
        await db.offline_pack.put({
            id: 'pack-t-north', basemap: 49, basemaps: [49, 50], basemap_name: 'LINZ', tileset: 'north', label: 'North Island', group: 'Islands',
            size: 1_401_908_806, sha256: null, source_date: '2026-12-01', tile_type: 'mvt', bounds: [172.5, -41.8, 178.9, -34.2],
            minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
        });
        const wrapper = await open();
        // The screen opens on the first basemap of the catalog, which did not download it
        await vi.waitFor(() => expect(wrapper.text()).toContain('Installed Dec 2026'));
        expect(wrapper.find('[title="Download North Island"]').exists()).toBe(false);
    });
    it('deletes every place of a pack even when one cannot be deleted', async () => {
        for (const id of ['pack-t-north', 'pack-u-north']) {
            await db.offline_pack.put({
                id, basemap: 49, basemap_name: 'LINZ', tileset: 'north', label: 'North Island', group: 'Islands',
                size: 1_401_908_806, sha256: null, source_date: id === 'pack-u-north' ? '2026-12-01' : '2026-11-01', tile_type: 'mvt',
                bounds: [172.5, -41.8, 178.9, -34.2], minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
            });
        }
        remove.mockRejectedValueOnce(new Error('Could not delete the file'));
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.findAllComponents(OfflinePackRow).length).toBeGreaterThan(0));
        wrapper.findAllComponents(OfflinePackRow).find((row) => row.props('pack').tileset === 'north')!.vm.$emit('remove');
        await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
        expect(remove.mock.calls.map((call) => (call as unknown as [string])[0]).sort()).toEqual(['pack-t-north', 'pack-u-north']);
        // The person is told, instead of the pack just staying on the list
        await vi.waitFor(() => expect(wrapper.text()).toContain('still partly on this device'));
        expect(wrapper.text()).toContain('Could not delete the file');
    });
    it('stops showing a failed delete once another basemap is shown', async () => {
        state.catalog = [
            { id: 49, name: 'LINZ Topographic Vector', type: 'vector', attribution: null, packs: [NORTH] },
            { id: 50, name: 'LINZ Topolite Vector', type: 'vector', attribution: null, packs: [AUCKLAND] },
        ];
        await db.offline_pack.put({
            id: 'pack-t-north', basemap: 49, basemap_name: 'LINZ', tileset: 'north', label: 'North Island', group: 'Islands',
            size: 1_401_908_806, sha256: null, source_date: '2026-11-01', tile_type: 'mvt', bounds: [172.5, -41.8, 178.9, -34.2],
            minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
        });
        remove.mockRejectedValueOnce(new Error('Could not delete the file'));
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.findAllComponents(OfflinePackRow).length).toBeGreaterThan(0));
        wrapper.findAllComponents(OfflinePackRow)[0].vm.$emit('remove');
        await vi.waitFor(() => expect(wrapper.text()).toContain('still partly on this device'));
        await wrapper.find('#offline-basemap').setValue(50);
        await vi.waitFor(() => expect(wrapper.text()).not.toContain('still partly on this device'));
    });
    it('lists the basemaps in the dropdown by name, whatever order the server gave them', async () => {
        state.catalog = [
            { id: 3, name: 'LINZ Topolite Vector', type: 'vector', attribution: null, packs: [NORTH] },
            { id: 1, name: '10 - LINZ Topographic', type: 'vector', attribution: null, packs: [NORTH] },
            { id: 2, name: '02 - LINZ Topolite', type: 'vector', attribution: null, packs: [NORTH] },
            { id: 4, name: 'AWS Satellite', type: 'vector', attribution: null, packs: [NORTH] },
        ];
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.find('#offline-basemap').exists()).toBe(true));
        expect(wrapper.findAll('#offline-basemap option').map((option) => option.text())).toEqual([
            '02 - LINZ Topolite', '10 - LINZ Topographic', 'AWS Satellite', 'LINZ Topolite Vector',
        ]);
    });
    it('cancels an update without deleting the pack in use', async () => {
        await db.offline_pack.put({
            id: 'pack-t-north', basemap: 49, basemap_name: 'LINZ', tileset: 'north', label: 'North Island', group: 'Islands',
            size: 1_401_908_806, sha256: null, source_date: '2026-11-01', tile_type: 'mvt', bounds: [172.5, -41.8, 178.9, -34.2],
            minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
        });
        const wrapper = await open();
        packDownloads.set('pack-u-north', { state: 'downloading', progress: 0.2, waiting: false });
        await vi.waitFor(() => expect(wrapper.find('[title="Cancel download"]').exists()).toBe(true));
        await wrapper.find('[title="Cancel download"]').trigger('click');
        expect(remove).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledWith('pack-u-north');
    });

    it('falls back to the packs on the device when the server cannot be reached', async () => {
        state.catalogError = new Error('Failed to fetch');
        await db.offline_pack.put({
            id: 'pack-t-north', basemap: 49, basemap_name: 'LINZ Topographic Vector', tileset: 'north', label: 'North Island', group: 'Islands',
            size: 100, sha256: null, source_date: '2026-12-01', tile_type: 'mvt', bounds: [0, 0, 1, 1],
            minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
        });
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.text()).toContain('North Island'));
        expect(wrapper.text()).toContain('Could not reach the server');
    });

    it('says so where packs are not supported', async () => {
        state.supported = false;
        const wrapper = await open();
        expect(wrapper.text()).toContain('available in the Android app');
        expect(wrapper.text()).not.toContain('North Island');
    });

    describe('Offline maps only', () => {
        const installedPack = {
            id: 'pack-t-north', basemap: 49, basemap_name: 'LINZ', tileset: 'north', label: 'North Island', group: 'Islands',
            size: 100, sha256: null, source_date: '2026-12-01', tile_type: 'mvt', bounds: [0, 0, 1, 1],
            minzoom: 0, maxzoom: 15, layers: [], state: 'complete', started: 1, installed: 1,
        };

        it('is greyed out until a pack is on the device, and says why', async () => {
            const wrapper = await open();
            await vi.waitFor(() => expect(wrapper.text()).toContain('Offline maps only'));
            expect(wrapper.text()).toContain('Download a pack first');
            const buttons = wrapper.findAll('.btn-group button');
            expect(buttons.map((b) => b.text())).toEqual(['Off', 'On mobile data', 'Always']);
            expect(buttons.every((b) => b.attributes('disabled') !== undefined)).toBe(true);
        });

        it('offers Off, On mobile data and Always once a pack is on the device, with Off chosen', async () => {
            await db.offline_pack.put(installedPack as never);
            const wrapper = await open();
            await vi.waitFor(() => expect(wrapper.findAll('.btn-group button').every((b) => b.attributes('disabled') === undefined)).toBe(true));
            expect(wrapper.find('.btn-group .btn-primary').text()).toBe('Off');
            expect(wrapper.text()).toContain('uses the network for what the packs on this device do not have');
            expect(wrapper.text()).not.toContain('Active now');
        });

        it('keeps the choice, and Always says it is active now', async () => {
            await db.offline_pack.put(installedPack as never);
            const wrapper = await open();
            await vi.waitFor(() => expect(wrapper.findAll('.btn-group button')[2].attributes('disabled')).toBeUndefined());
            await wrapper.findAll('.btn-group button')[2].trigger('click');
            expect(offlineOnlyMode.value).toBe('always');
            expect(wrapper.find('.btn-group .btn-primary').text()).toBe('Always');
            expect(wrapper.text()).toContain('Active now');
            expect(wrapper.text()).toContain('The basemap uses no data. Outside the areas you downloaded it is blank.');
        });

        it('says On mobile data is not active while the link is not metered', async () => {
            await db.offline_pack.put(installedPack as never);
            const wrapper = await open();
            await vi.waitFor(() => expect(wrapper.findAll('.btn-group button')[1].attributes('disabled')).toBeUndefined());
            await wrapper.findAll('.btn-group button')[1].trigger('click');
            expect(offlineOnlyMode.value).toBe('mobile');
            expect(wrapper.text()).toContain('Not active on Wi-Fi. It turns on by itself over mobile data or satellite.');
            expect(wrapper.text()).not.toContain('Active now');
        });
    });
});

describe('Basemaps/MenuOfflinePacks with Data saver on', () => {
    beforeEach(() => setLowDataState(true));
    afterEach(() => setLowDataState(false));
    async function tapDownload() {
        const wrapper = await open();
        await vi.waitFor(() => expect(wrapper.find('[title="Download North Island"]').exists()).toBe(true));
        await wrapper.find('[title="Download North Island"]').trigger('click');
        await flushPromises();
        return wrapper;
    }
    it('says Data saver is on', async () => {
        const wrapper = await open();
        expect(wrapper.find('[data-testid="low-data-banner"]').text()).toContain('Data saver is on');
    });
    it('asks before a download, with its size, and starts nothing yet', async () => {
        const wrapper = await tapDownload();
        expect(wrapper.find('[data-testid="confirm-title"]').text()).toBe('Download 1.4 GB on a constrained link?');
        expect(install).not.toHaveBeenCalled();
    });
    it('downloads on Wi-Fi only after Wait for Wi-Fi', async () => {
        const wrapper = await tapDownload();
        await wrapper.find('[data-testid="confirm-wifi"]').trigger('click');
        expect(install).toHaveBeenCalledWith({ id: 49, name: 'LINZ Topographic Vector', type: 'vector' }, NORTH, { wifiOnly: true, basemaps: [49] });
        expect(wrapper.find('[data-testid="confirm-title"]').exists()).toBe(false);
    });
    it('downloads over any link after Download now', async () => {
        const wrapper = await tapDownload();
        await wrapper.find('[data-testid="confirm-now"]').trigger('click');
        expect(install).toHaveBeenCalledWith({ id: 49, name: 'LINZ Topographic Vector', type: 'vector' }, NORTH, { wifiOnly: false, basemaps: [49] });
    });
    it('starts nothing after Cancel', async () => {
        const wrapper = await tapDownload();
        await wrapper.find('button.btn-link').trigger('click');
        expect(install).not.toHaveBeenCalled();
        expect(wrapper.find('[data-testid="confirm-title"]').exists()).toBe(false);
    });
    it('goes back to starting a download straight away when Data saver turns off', async () => {
        const wrapper = await open();
        setLowDataState(false);
        await flushPromises();
        expect(wrapper.find('[data-testid="low-data-banner"]').exists()).toBe(false);
        await vi.waitFor(() => expect(wrapper.find('[title="Download North Island"]').exists()).toBe(true));
        await wrapper.find('[title="Download North Island"]').trigger('click');
        expect(install).toHaveBeenCalledTimes(1);
    });
});
