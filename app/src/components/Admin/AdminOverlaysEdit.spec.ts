import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const GET = vi.fn();
const PATCH = vi.fn();
const PUT = vi.fn();
const refresh = vi.fn();

vi.mock('vue-router', async (orig) => ({
    ...(await orig<object>()),
    useRoute: () => ({ params: { overlay: '5' } }),
    useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('../../std.ts', () => ({
    server: {
        GET: (...args: unknown[]) => GET(...args),
        PATCH: (...args: unknown[]) => PATCH(...args),
        PUT: (...args: unknown[]) => PUT(...args),
    },
    std: vi.fn(),
    stdurl: (u: string) => new URL(u, 'https://example.test'),
}));
vi.mock('../../base/config.ts', () => ({
    default: { refresh: (...args: unknown[]) => refresh(...args) },
}));
vi.mock('../../utils/tilejson.ts', async (orig) => ({
    ...(await orig<object>()),
    fetchBasemapTileJSON: vi.fn(async () => ({ vector_layers: [] })),
}));

import AdminOverlaysEdit from './AdminOverlaysEdit.vue';

const stored = {
    id: 5, name: 'AWS Standard Dark', url: 'https://x/{z}/{x}/{y}', type: 'vector', protocol: 'zxy',
    username: null, overlay: false, hidden: false, styles: [],
};

type Vm = { editing: { terrain: number | null }; saveOverlay(): Promise<void> };

async function open(terrain: Record<string, number> | null = null) {
    let server = terrain;
    GET.mockImplementation(async () => ({ data: stored, error: undefined }));
    PATCH.mockResolvedValue({ data: stored, error: undefined });
    PUT.mockImplementation(async (_path: string, req: { body: Record<string, Record<string, number> | null> }) => {
        server = req.body['map::terrain::by-basemap'];
        return { data: {}, error: undefined };
    });
    refresh.mockImplementation(async () => (server ? { 'map::terrain::by-basemap': server } : {}));
    const wrapper = mount(AdminOverlaysEdit, {
        global: { stubs: { UserSelect: true, StyleContainer: true, BasemapTypeSelector: true } },
    });
    await flushPromises();
    return wrapper;
}

describe('Admin/AdminOverlaysEdit terrain assignment', () => {
    afterEach(() => { GET.mockReset(); PATCH.mockReset(); PUT.mockReset(); refresh.mockReset(); });

    it('loads the assigned terrain', async () => {
        const wrapper = await open({ '5': 9 });
        expect((wrapper.vm as unknown as Vm).editing.terrain).toBe(9);
        wrapper.unmount();
    });

    it('saves a newly picked terrain after the basemap', async () => {
        const wrapper = await open();
        const vm = wrapper.vm as unknown as Vm;
        vm.editing.terrain = 9;
        await vm.saveOverlay();
        expect(PATCH).toHaveBeenCalled();
        expect(PUT).toHaveBeenCalledWith('/api/config', { body: { 'map::terrain::by-basemap': { '5': 9 } } });
        wrapper.unmount();
    });

    it('does not touch the setting when the terrain is unchanged', async () => {
        const wrapper = await open({ '5': 9 });
        await (wrapper.vm as unknown as Vm).saveOverlay();
        expect(PATCH).toHaveBeenCalled();
        expect(PUT).not.toHaveBeenCalled();
        wrapper.unmount();
    });
});
describe('Admin/AdminOverlaysEdit offline packs', () => {
    afterEach(() => { GET.mockReset(); PATCH.mockReset(); PUT.mockReset(); refresh.mockReset(); });
    it('saves the offline packs ticked in the form', async () => {
        GET.mockImplementation(async (path: string) => {
            if (path === '/api/basemap/{:basemapid}/offline') {
                return { data: { basemap: 5, enabled: false, packs: [], issues: [] }, error: undefined };
            }
            return { data: stored, error: undefined };
        });
        PATCH.mockResolvedValue({ data: stored, error: undefined });
        PUT.mockResolvedValue({ data: {}, error: undefined });
        refresh.mockResolvedValue({});
        const wrapper = mount(AdminOverlaysEdit, {
            attachTo: document.body,
            global: { stubs: { UserSelect: true, StyleContainer: true, BasemapTypeSelector: true } },
        });
        await flushPromises();
        Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.includes('Advanced Options'))!.click();
        await flushPromises();
        const section = Array.from(document.body.querySelectorAll('div.row.border.rounded')).find((el) => el.textContent?.includes('Offline Packs'));
        expect(section).toBeTruthy();
        (section!.querySelector('input[type=checkbox]') as HTMLInputElement).click();
        await flushPromises();
        await (wrapper.vm as unknown as Vm).saveOverlay();
        expect(PUT).toHaveBeenCalledWith('/api/basemap/{:basemapid}/offline', {
            params: { path: { ':basemapid': 5 } },
            body: { enabled: true, packs: [] },
        });
        wrapper.unmount();
    });
});
