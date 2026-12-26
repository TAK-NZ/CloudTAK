import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const GET = vi.fn();
const PATCH = vi.fn();
const PUT = vi.fn();
const POST = vi.fn();
const refresh = vi.fn();
let systemAdmin = true;

vi.mock('../../std.ts', () => ({
    server: {
        GET: (...args: unknown[]) => GET(...args),
        PATCH: (...args: unknown[]) => PATCH(...args),
        PUT: (...args: unknown[]) => PUT(...args),
        POST: (...args: unknown[]) => POST(...args),
    },
    std: vi.fn(),
    stdurl: (u: string) => new URL(u, 'https://example.test'),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: { get: vi.fn(async () => ({ value: null })) } }));
vi.mock('../../base/profile.ts', () => ({
    default: { get: vi.fn(async () => ({ value: systemAdmin })) },
}));
vi.mock('../../base/config.ts', () => ({
    default: { refresh: (...args: unknown[]) => refresh(...args) },
}));
vi.mock('../../utils/tilejson.ts', async (orig) => ({
    ...(await orig<object>()),
    fetchBasemapTileJSON: vi.fn(async () => ({ vector_layers: [] })),
}));

import EditModal from './EditModal.vue';
import BasemapSelect from '../../components/util/BasemapSelect.vue';

const stored = {
    id: 5, name: 'AWS Standard Dark', url: 'https://x/{z}/{x}/{y}', type: 'vector', protocol: 'zxy',
    username: null, overlay: false, hidden: false, styles: [],
};

const mounted: Array<{ unmount(): void }> = [];

const dem = { id: 9, name: 'AWS DEM', type: 'raster-dem', url: 'https://x/{z}/{x}/{y}', username: null, overlay: false, hidden: false };

type Vm = { editing: { terrain: number | null }; save(): Promise<void> };

async function open(opts: { terrain?: Record<string, number> | null; dropWrites?: boolean } = {}) {
    // The server's copy of the setting
    let server: Record<string, number> | null = opts.terrain ?? null;
    GET.mockImplementation(async () => ({ data: stored, error: undefined }));
    PATCH.mockResolvedValue({ data: stored, error: undefined });
    PUT.mockImplementation(async (_path: string, req: { body: Record<string, Record<string, number> | null> }) => {
        if (!opts.dropWrites) server = req.body['map::terrain::by-basemap'];
        return { data: {}, error: undefined };
    });
    refresh.mockImplementation(async () => (server ? { 'map::terrain::by-basemap': server } : {}));
    const wrapper = mount(EditModal, {
        props: { basemap: { id: 5, name: 'AWS Standard Dark' } },
        global: { stubs: { TablerModal: { template: '<div><slot /></div>' }, BasemapTypeSelector: true } },
    });
    await flushPromises();
    mounted.push(wrapper);
    return wrapper;
}

describe('Basemaps/EditModal terrain assignment', () => {
    beforeEach(() => { systemAdmin = true; });
    afterEach(() => { mounted.splice(0).forEach((w) => w.unmount()); GET.mockReset(); PATCH.mockReset(); PUT.mockReset(); POST.mockReset(); refresh.mockReset(); });

    it('loads the assigned terrain of a server basemap', async () => {
        const wrapper = await open({ terrain: { '5': 9 } });
        expect((wrapper.vm as unknown as Vm).editing.terrain).toBe(9);
    });

    it('saves a newly picked terrain to the by-basemap setting', async () => {
        const wrapper = await open();
        const vm = wrapper.vm as unknown as Vm;
        vm.editing.terrain = 9;
        await vm.save();
        expect(PATCH).toHaveBeenCalled();
        expect(PUT).toHaveBeenCalledWith('/api/config', { body: { 'map::terrain::by-basemap': { '5': 9 } } });
    });

    it('removes the assignment when the terrain is cleared', async () => {
        const wrapper = await open({ terrain: { '5': 9, '7': 3 } });
        const vm = wrapper.vm as unknown as Vm;
        vm.editing.terrain = null;
        await vm.save();
        expect(PUT).toHaveBeenCalledWith('/api/config', { body: { 'map::terrain::by-basemap': { '7': 3 } } });
    });

    it('reports a terrain the server did not keep', async () => {
        const wrapper = await open({ dropWrites: true });
        const vm = wrapper.vm as unknown as Vm;
        vm.editing.terrain = 9;
        await expect(vm.save()).rejects.toThrow('did not keep its terrain');
    });

    it('saves the terrain picked in the real picker', async () => {
        GET.mockImplementation(async (path: string) => {
            if (path === '/api/basemap') {
                return { data: { total: 1, collections: [], items: [dem] }, error: undefined };
            }
            if (path === '/api/basemap/{:basemapid}') {
                return { data: stored, error: undefined };
            }
            return { data: stored, error: undefined };
        });
        PATCH.mockResolvedValue({ data: stored, error: undefined });
        let server: Record<string, number> | null = null;
        PUT.mockImplementation(async (_p: string, req: { body: Record<string, Record<string, number> | null> }) => {
            server = req.body['map::terrain::by-basemap'];
            return { data: {}, error: undefined };
        });
        refresh.mockImplementation(async () => (server ? { 'map::terrain::by-basemap': server } : {}));
        const wrapper = mount(EditModal, {
            props: { basemap: { id: 5, name: 'AWS Standard Dark' } },
            global: { stubs: { TablerModal: { template: '<div><slot /></div>' }, BasemapTypeSelector: true } },
        });
        await flushPromises();
        mounted.push(wrapper);
        const adv = Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.includes('Advanced Options'));
        expect(adv).toBeTruthy();
        adv!.click();
        await flushPromises();
        const selects = wrapper.findAllComponents(BasemapSelect);
        const picker = selects.find((c) => c.props('type') === 'raster-dem');
        expect(picker).toBeTruthy();
        const item = picker!.findComponent({ name: 'StandardItemBasemap' });
        expect(item.exists()).toBe(true);
        await item.trigger('click');
        await flushPromises();
        expect((wrapper.vm as unknown as Vm).editing.terrain).toBe(9);
        await (wrapper.vm as unknown as Vm).save();
        expect(PUT).toHaveBeenCalledWith('/api/config', { body: { 'map::terrain::by-basemap': { '5': 9 } } });
    });

    it('offers offline packs for a terrain (raster-dem) basemap too', async () => {
        GET.mockImplementation(async (path: string) => {
            if (path === '/api/basemap/{:basemapid}/offline') {
                return { data: { basemap: 9, enabled: false, packs: [], issues: [] }, error: undefined };
            }
            return { data: { ...stored, id: 9, type: 'raster-dem' }, error: undefined };
        });
        refresh.mockResolvedValue({});
        const wrapper = mount(EditModal, {
            props: { basemap: { id: 9, name: 'AWS DEM' } },
            global: { stubs: { TablerModal: { template: '<div><slot /></div>' }, BasemapTypeSelector: true } },
        });
        await flushPromises();
        mounted.push(wrapper);
        Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.includes('Advanced Options'))!.click();
        await flushPromises();
        expect(Array.from(document.body.querySelectorAll('div.row.border.rounded')).some((el) => el.textContent?.includes('Offline Packs'))).toBe(true);
    });
    it('saves the offline packs ticked in the form, although the form is replaced by a spinner while saving', async () => {
        GET.mockImplementation(async (path: string) => {
            if (path === '/api/basemap/{:basemapid}/offline') {
                return { data: { basemap: 5, enabled: false, packs: [], issues: [] }, error: undefined };
            }
            return { data: stored, error: undefined };
        });
        PATCH.mockResolvedValue({ data: stored, error: undefined });
        PUT.mockResolvedValue({ data: {}, error: undefined });
        refresh.mockResolvedValue({});
        const wrapper = mount(EditModal, {
            props: { basemap: { id: 5, name: 'AWS Standard Dark' } },
            global: { stubs: { TablerModal: { template: '<div><slot /></div>' }, BasemapTypeSelector: true } },
        });
        await flushPromises();
        mounted.push(wrapper);
        Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.includes('Advanced Options'))!.click();
        await flushPromises();
        const section = Array.from(document.body.querySelectorAll('div.row.border.rounded')).find((el) => el.textContent?.includes('Offline Packs'));
        expect(section).toBeTruthy();
        const toggle = section!.querySelector('input[type=checkbox]') as HTMLInputElement;
        toggle.click();
        await flushPromises();
        await (wrapper.vm as unknown as Vm).save();
        expect(PUT).toHaveBeenCalledWith('/api/basemap/{:basemapid}/offline', {
            params: { path: { ':basemapid': 5 } },
            body: { enabled: true, packs: [] },
        });
    });
});

describe('Basemaps/EditModal rejected values', () => {
    beforeEach(() => { systemAdmin = true; });
    afterEach(() => { mounted.splice(0).forEach((w) => w.unmount()); GET.mockReset(); PATCH.mockReset(); PUT.mockReset(); POST.mockReset(); refresh.mockReset(); });

    it('flags a name over 64 characters on the field and does not send the save', async () => {
        const wrapper = await open();
        const vm = wrapper.vm as unknown as Vm & { editing: { name: string } };

        vm.editing.name = 'x'.repeat(65);
        await flushPromises();
        expect(document.body.textContent).toContain('Name must be 64 characters or fewer (currently 65)');

        await vm.save();
        expect(PATCH).not.toHaveBeenCalled();

        vm.editing.name = 'x'.repeat(64);
        await flushPromises();
        expect(document.body.textContent).not.toContain('characters or fewer');

        await vm.save();
        expect(PATCH).toHaveBeenCalled();
    });

    it('names the field the server rejected', async () => {
        const wrapper = await open();
        PATCH.mockResolvedValue({
            data: undefined,
            error: {
                message: 'Validation Error PATCH /basemap/:basemapid',
                messages: [{ type: 'Body', errors: [{ instancePath: '/tilesize', message: 'must be >= 256' }] }],
            },
        });

        await expect((wrapper.vm as unknown as Vm).save()).rejects.toThrow('Tile Size must be >= 256');
    });
});
