import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const GET = vi.fn();
const tilesGET = vi.fn();
vi.mock('../../std.ts', () => ({
    server: { GET: (...args: unknown[]) => GET(...args) },
    getTiles: vi.fn(async () => ({ GET: (...args: unknown[]) => tilesGET(...args) })),
    getRuntimeToken: vi.fn(async () => 'token'),
}));

import OfflinePackAddDialog from './OfflinePackAddDialog.vue';

const info = (tileset: string, over: Record<string, unknown> = {}) => ({
    tileset, label: '', group: '', available: true, size: 1401908806, updated: null, source_date: '2026-12-01', sha256: null,
    tile_type: 'mvt', bounds: [165.5, -47.8, 174.6, -40.1], minzoom: 0, maxzoom: 15, layers: ['road', 'water'], ...over,
});
const existing = [{ ...info('linz-vector-north-island'), label: 'North Island', group: 'Islands' }];
const mounted: Array<{ unmount(): void }> = [];

const files: Record<string, ReturnType<typeof info> | Error> = {};

async function open(have = existing) {
    tilesGET.mockResolvedValue({
        data: {
            items: [
                'public/linz-vector-north-island.pmtiles', 'public/linz-vector-south-island.pmtiles',
                'public/linz-vector-otago.pmtiles', 'public/nz-buildings.pmtiles',
            ].map((name) => ({ name })),
        },
    });
    GET.mockImplementation(async (_path: string, req: { params: { path: { ':tileset': string } } }) => {
        const found = files[req.params.path[':tileset']];
        if (found instanceof Error) return { error: { message: found.message } };
        return found ? { data: found } : { error: { message: 'Hosted tileset does not exist' } };
    });
    const wrapper = mount(OfflinePackAddDialog, {
        props: { existing: have },
        global: { stubs: { teleport: true } },
    });
    await flushPromises();
    mounted.push(wrapper);
    return wrapper;
}

async function pick(wrapper: Awaited<ReturnType<typeof open>>, name: string) {
    const row = wrapper.findAll('.tileset-list > *').find((item) => item.text() === name);
    if (!row) throw new Error(`No row for ${name}: ${wrapper.text()}`);
    await row.trigger('click');
    await flushPromises();
}

afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount());
    GET.mockReset();
    tilesGET.mockReset();
    for (const key of Object.keys(files)) delete files[key];
});

describe('Basemaps/OfflinePackAddDialog', () => {
    it('lists the hosted tilesets that are not packs yet', async () => {
        const wrapper = await open();
        const names = wrapper.findAll('.tileset-list > *').map((row) => row.text());
        expect(names).toEqual(['linz-vector-otago', 'linz-vector-south-island', 'nz-buildings']);
        expect(wrapper.find('button.btn-primary').attributes('disabled')).toBeDefined();
    });

    it('filters the list', async () => {
        const wrapper = await open();
        await wrapper.find('input').setValue('south');
        expect(wrapper.findAll('.tileset-list > *').map((row) => row.text())).toEqual(['linz-vector-south-island']);
    });

    it('reads a tileset when it is picked and adds it with a label and a group', async () => {
        files['linz-vector-south-island'] = info('linz-vector-south-island');
        const wrapper = await open();
        await pick(wrapper, 'linz-vector-south-island');

        expect(wrapper.text()).toContain('Read from the file');
        expect(wrapper.text()).toContain('165.5, -47.8, 174.6, -40.1');
        expect(wrapper.text()).toContain('0 to 15');
        expect(wrapper.text()).toContain('2026-12-01');
        expect(wrapper.text()).toContain('2 layers');
        expect(GET).toHaveBeenCalledWith('/api/offline/tileset/{:tileset}', { params: { path: { ':tileset': 'linz-vector-south-island' } } });

        const inputs = wrapper.findAll('input');
        await inputs[inputs.length - 2].setValue('The South');
        await inputs[inputs.length - 1].setValue(' Islands ');
        await wrapper.find('button.btn-primary').trigger('click');

        const added = wrapper.emitted('add')?.[0]?.[0] as Array<{ tileset: string; label: string; group: string; size: number }>;
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ tileset: 'linz-vector-south-island', label: 'The South', group: 'Islands', size: 1401908806 });
    });

    it('suggests a label from the name, without the words the existing packs share', async () => {
        files['linz-vector-south-island'] = info('linz-vector-south-island');
        const wrapper = await open();
        await pick(wrapper, 'linz-vector-south-island');
        expect(wrapper.find('input[placeholder="South Island"]').exists()).toBe(true);
        await wrapper.find('button.btn-primary').trigger('click');
        const added = wrapper.emitted('add')?.[0]?.[0] as Array<{ label: string }>;
        expect(added[0].label).toBe('South Island');
    });

    it('suggests the whole name when there is nothing to compare it with', async () => {
        files['linz-vector-south-island'] = info('linz-vector-south-island');
        const wrapper = await open([]);
        await pick(wrapper, 'linz-vector-south-island');
        await wrapper.find('button.btn-primary').trigger('click');
        const added = wrapper.emitted('add')?.[0]?.[0] as Array<{ label: string }>;
        expect(added[0].label).toBe('Linz Vector South Island');
    });

    it('refuses a pack that does not fit the packs already there', async () => {
        files['linz-vector-south-island'] = info('linz-vector-south-island', { maxzoom: 14 });
        const wrapper = await open();
        await pick(wrapper, 'linz-vector-south-island');

        expect(wrapper.text()).toContain('These do not fit the other packs');
        expect(wrapper.text()).toContain('Zoom range 0 to 14 does not match 0 to 15 of linz-vector-north-island');
        expect(wrapper.find('button.btn-primary').attributes('disabled')).toBeDefined();
    });

    it('adds several at once, with labels from the shared prefix and one group', async () => {
        files['linz-vector-south-island'] = info('linz-vector-south-island');
        files['linz-vector-otago'] = info('linz-vector-otago', { size: 629674624 });
        const wrapper = await open();
        await pick(wrapper, 'linz-vector-south-island');
        await pick(wrapper, 'linz-vector-otago');

        expect(wrapper.text()).toContain('2 packs');
        expect(wrapper.find('button.btn-primary').text()).toBe('Add 2 Packs');
        const inputs = wrapper.findAll('input');
        await inputs[inputs.length - 1].setValue('Regions');
        await wrapper.find('button.btn-primary').trigger('click');

        const added = wrapper.emitted('add')?.[0]?.[0] as Array<{ tileset: string; label: string; group: string }>;
        expect(added.map((pack) => [pack.tileset, pack.label, pack.group])).toEqual([
            ['linz-vector-south-island', 'South Island', 'Regions'],
            ['linz-vector-otago', 'Otago', 'Regions'],
        ]);
    });

    it('shows why a file could not be read and keeps Add off', async () => {
        files['nz-buildings'] = new Error('The PMTiles metadata is not valid JSON');
        const wrapper = await open();
        await pick(wrapper, 'nz-buildings');
        expect(wrapper.text()).toContain('A file could not be read');
        expect(wrapper.text()).toContain('The PMTiles metadata is not valid JSON');
        expect(wrapper.find('button.btn-primary').attributes('disabled')).toBeDefined();
    });

    it('is open to the first pack of a basemap that has none', async () => {
        files['linz-vector-south-island'] = info('linz-vector-south-island', { maxzoom: 14 });
        const wrapper = await open([]);
        await pick(wrapper, 'linz-vector-south-island');
        expect(wrapper.text()).not.toContain('do not fit');
        expect(wrapper.find('button.btn-primary').attributes('disabled')).toBeUndefined();
    });

    it('closes without adding', async () => {
        const wrapper = await open();
        await wrapper.find('button.btn-link').trigger('click');
        expect(wrapper.emitted('close')).toHaveLength(1);
        expect(wrapper.emitted('add')).toBeUndefined();
    });

    it('keeps every file read when tilesets are picked while earlier reads are still running', async () => {
        const wrapper = await open([]);
        const requests: Array<{ name: string; answer: () => void }> = [];
        GET.mockImplementation((_path: string, req: { params: { path: { ':tileset': string } } }) => new Promise((resolve) => {
            const name = req.params.path[':tileset'];
            requests.push({ name, answer: () => resolve({ data: info(name, { size: 1000 }) }) });
        }));
        const click = async (name: string) => {
            const row = wrapper.findAll('.tileset-list > *').find((item) => item.text() === name)!;
            await row.trigger('click');
            await flushPromises();
        };
        await click('linz-vector-north-island');
        await click('linz-vector-south-island');
        await click('linz-vector-otago');
        // Answer in the order the requests were made, one at a time
        for (const request of [...requests]) {
            request.answer();
            await flushPromises();
        }
        expect(wrapper.text()).toContain('3 packs');
        const add = wrapper.findAll('button').find((b) => b.text().startsWith('Add'))!;
        expect(add.attributes('disabled')).toBeUndefined();
    });
});
