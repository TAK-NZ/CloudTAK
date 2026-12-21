import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

const GET = vi.fn();
const PUT = vi.fn();
vi.mock('../../std.ts', () => ({
    server: { GET: (...args: unknown[]) => GET(...args), PUT: (...args: unknown[]) => PUT(...args) },
    getTiles: vi.fn(async () => ({ GET: vi.fn(async () => ({ data: { items: [] } })) })),
    getRuntimeToken: vi.fn(async () => 'token'),
}));

import OfflinePacksSection from './OfflinePacksSection.vue';
import OfflinePackAddDialog from './OfflinePackAddDialog.vue';
import { SAVE_HOOKS } from './offline-hooks.ts';
import type { SaveHook } from './offline-hooks.ts';

const pack = (tileset: string, label: string, over: Record<string, unknown> = {}) => ({
    tileset, label, group: 'Islands', available: true, size: 1401908806, updated: null, source_date: '2026-12-01', sha256: 'f'.repeat(64),
    tile_type: 'mvt', bounds: [0, 0, 1, 1], minzoom: 0, maxzoom: 15, layers: ['road', 'water'], ...over,
});

const mounted: Array<{ unmount(): void }> = [];

async function open(response: unknown, hooks = new Set<SaveHook>()) {
    GET.mockResolvedValue({ data: response });
    // The editor provides the set the section registers its save in
    const Host = defineComponent({
        provide: { [SAVE_HOOKS as symbol]: hooks },
        render: () => h(OfflinePacksSection, { basemapId: 5 }),
    });
    const wrapper = mount(Host, { global: { stubs: { teleport: true } } });
    await flushPromises();
    mounted.push(wrapper);
    return { wrapper, hooks };
}

afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount());
    GET.mockReset();
    PUT.mockReset();
});

describe('Basemaps/OfflinePacksSection', () => {
    const two = {
        basemap: 5, enabled: true, issues: [],
        packs: [pack('north', 'North Island'), pack('south', 'South Island')],
    };

    it('shows the packs of the basemap and says they fit together', async () => {
        const { wrapper } = await open(two);
        expect(GET).toHaveBeenCalledWith('/api/basemap/{:basemapid}/offline', { params: { path: { ':basemapid': 5 } } });
        const text = wrapper.text();
        expect(text).toContain('North Island');
        expect(text).toContain('South Island');
        expect(text).toContain('north.pmtiles');
        expect(text).toContain('Zoom 0 to 15');
        expect(text).toContain('1.4 GB');
        expect(text).toContain('source 2026-12-01');
        expect(text).toContain('Packs are consistent');
        expect(text).toContain('All 2 packs share the zoom range 0 to 15 and the source date 2026-12-01');
    });

    it('warns when the packs do not fit together', async () => {
        const { wrapper } = await open({ ...two, packs: [pack('north', 'North'), pack('south', 'South', { maxzoom: 14 })] });
        expect(wrapper.text()).toContain('Packs do not fit together');
        expect(wrapper.text()).toContain('south: Zoom range 0 to 14 does not match 0 to 15 of north');
        expect(wrapper.text()).not.toContain('Packs are consistent');
    });

    it('marks a pack whose hosted tileset is gone, and leaves it out of the check', async () => {
        const { wrapper } = await open({ ...two, packs: [pack('north', 'North'), pack('gone', 'Gone', { available: false, maxzoom: 0, size: 0 })] });
        expect(wrapper.text()).toContain('This hosted tileset no longer exists');
        expect(wrapper.text()).not.toContain('Packs do not fit together');
    });

    it('hides the list while offline downloads are off and there are no packs', async () => {
        const { wrapper } = await open({ basemap: 5, enabled: false, packs: [], issues: [] });
        expect(wrapper.text()).toContain('Allow Offline Download');
        expect(wrapper.text()).not.toContain('Add Offline Pack');
    });

    it('treats an answer that is not a pack list as no packs', async () => {
        const { wrapper } = await open({ id: 5, name: 'A basemap' });
        expect(wrapper.text()).toContain('Allow Offline Download');
        expect(wrapper.text()).not.toContain('Add Offline Pack');
    });

    it('saves nothing when nothing changed', async () => {
        const { hooks } = await open(two);
        expect(hooks.size).toBe(1);
        for (const hook of hooks) await hook(5);
        expect(PUT).not.toHaveBeenCalled();
    });

    it('saves the changed list with the basemap, once', async () => {
        const { wrapper, hooks } = await open(two);
        PUT.mockResolvedValue({ data: {} });

        // Remove the first pack
        await wrapper.find('[title="Remove Pack"]').trigger('click');
        expect(wrapper.text()).not.toContain('North Island');
        expect(wrapper.text()).toContain('Saved with the basemap');

        for (const hook of hooks) await hook(5);
        expect(PUT).toHaveBeenCalledTimes(1);
        expect(PUT).toHaveBeenCalledWith('/api/basemap/{:basemapid}/offline', {
            params: { path: { ':basemapid': 5 } },
            body: { enabled: true, packs: [{ tileset: 'south', label: 'South Island', group: 'Islands' }] },
        });
        expect(wrapper.text()).not.toContain('Saved with the basemap');

        for (const hook of hooks) await hook(5);
        expect(PUT).toHaveBeenCalledTimes(1);
    });

    it('saves a changed label and the switch', async () => {
        const { wrapper, hooks } = await open(two);
        PUT.mockResolvedValue({ data: {} });

        await wrapper.find('[title="Edit Label"]').trigger('click');
        await wrapper.find('input[type="text"]').setValue('  The North  ');
        await wrapper.find('input[type="checkbox"]').setValue(false);

        for (const hook of hooks) await hook(5);
        const body = PUT.mock.calls[0][1].body;
        expect(body.enabled).toBe(false);
        expect(body.packs[0]).toEqual({ tileset: 'north', label: 'The North', group: 'Islands' });
    });

    it('lets the server reason reach the person saving when the list is refused', async () => {
        const { wrapper, hooks } = await open(two);
        PUT.mockResolvedValue({ error: { message: 'Source date 2026-11-01 does not match 2026-12-01' } });
        await wrapper.find('[title="Remove Pack"]').trigger('click');
        await expect(async () => { for (const hook of hooks) await hook(5); }).rejects.toThrow('The basemap was saved but its offline packs were not: Source date 2026-11-01');
    });

    it('shows six packs and the rest behind a link', async () => {
        const many = Array.from({ length: 8 }, (_, i) => pack(`p${i}`, `Pack ${i}`));
        const { wrapper } = await open({ ...two, packs: many });
        expect(wrapper.findAll('[title="Remove Pack"]')).toHaveLength(6);
        await wrapper.find('a').trigger('click');
        expect(wrapper.findAll('[title="Remove Pack"]')).toHaveLength(8);
        expect(wrapper.text()).toContain('Show fewer');
    });

    it('opens the dialog and takes the packs it adds, to be saved with the basemap', async () => {
        const { wrapper, hooks } = await open({ ...two, packs: [pack('north', 'North Island')] });
        PUT.mockResolvedValue({ data: {} });
        expect(wrapper.findComponent(OfflinePackAddDialog).exists()).toBe(false);

        const addButton = wrapper.findAll('button').find((button) => button.text().includes('Add Offline Pack'));
        await addButton?.trigger('click');
        const dialog = wrapper.findComponent(OfflinePackAddDialog);
        expect(dialog.exists()).toBe(true);
        expect(dialog.props('existing')).toHaveLength(1);

        dialog.vm.$emit('add', [pack('south', 'South Island')]);
        await flushPromises();
        expect(wrapper.findComponent(OfflinePackAddDialog).exists()).toBe(false);
        expect(wrapper.text()).toContain('South Island');
        expect(wrapper.text()).toContain('Saved with the basemap');

        for (const hook of hooks) await hook(5);
        expect(PUT.mock.calls[0][1].body.packs.map((p: { tileset: string }) => p.tileset)).toEqual(['north', 'south']);
    });

    it('removes its hook when it goes away', async () => {
        const { wrapper, hooks } = await open(two);
        expect(hooks.size).toBe(1);
        wrapper.unmount();
        expect(hooks.size).toBe(0);
    });

    it('says so when no editor provides the save hooks, instead of silently saving nothing', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        GET.mockResolvedValue({ data: { basemap: 5, enabled: false, packs: [], issues: [] } });
        const wrapper = mount(OfflinePacksSection, { props: { basemapId: 5 }, global: { stubs: { teleport: true } } });
        await flushPromises();
        mounted.push(wrapper);
        expect(error).toHaveBeenCalledWith('The Offline Packs section is used outside an editor that saves it');
        error.mockRestore();
    });
});
