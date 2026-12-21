import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { DBOfflinePack } from '../../database.ts';

const state = vi.hoisted(() => ({
    protocols: new Map<string, (params: { url: string }) => Promise<{ data: Record<string, unknown> }>>(),
    online: true,
    fetched: undefined as unknown,
}));

vi.mock('maplibre-gl', () => ({
    addProtocol: (name: string, fn: never) => { state.protocols.set(name, fn); },
}));
vi.mock('@capacitor/core', () => ({
    Capacitor: { getPlatform: () => 'android', convertFileSrc: (uri: string) => uri }
}));
vi.mock('@capacitor/filesystem', () => ({
    Directory: { Documents: 'DOCUMENTS', External: 'EXTERNAL' },
    Filesystem: {},
}));
vi.mock('../../std.ts', () => ({
    std: vi.fn(),
    serverUrl: 'https://api.example.com',
    getRuntimeToken: async () => 'tok',
    getTilesConfig: async () => ({ url: 'https://tiles.example.com' }),
}));
vi.mock('../../utils/tilejson.ts', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../utils/tilejson.ts')>(),
    fetchBasemapTileJSON: vi.fn(async () => {
        if (!state.online) throw new Error('Failed to fetch');
        return state.fetched;
    }),
}));

function pack(over: Partial<DBOfflinePack> = {}): DBOfflinePack {
    return {
        id: 'pack-48-a', basemap: 48, basemap_name: 'LINZ', tileset: 'a', label: 'A', group: 'Islands',
        size: 100, sha256: null, source_date: '2026-11-01', tile_type: 'mvt', bounds: [172, -42, 179, -34],
        minzoom: 0, maxzoom: 12, layers: ['water'], state: 'complete', started: 1, installed: 1, ...over,
    };
}

async function load(packs: Array<DBOfflinePack>) {
    vi.resetModules();
    const { db } = await import('../../database.ts');
    await db.offline_pack.bulkPut(packs);
    const mod = await import('./tilejson.ts');
    mod.registerTileJSONProtocol();
    mod.setOverlayTileJSON(1, { url: '/api/basemap/48/tiles', tilejson: null });
    return async () => (await state.protocols.get('cloudtak-tilejson')!({ url: 'cloudtak-tilejson://1' })).data;
}

function onLine(value: boolean) {
    Object.defineProperty(globalThis.navigator, 'onLine', { value, configurable: true });
}

beforeEach(async () => {
    await Dexie.delete('CloudTAK');
    state.protocols.clear();
    state.online = true;
    state.fetched = {
        tilejson: '3.0.0', minzoom: 0, maxzoom: 15,
        tiles: ['https://tiles.example.com/tiles/basemap/48/{z}/{x}/{y}'],
    };
    onLine(true);
});

describe('basemap TileJSON with offline packs', () => {
    it('leaves a basemap without packs alone', async () => {
        const tilejson = await load([]);
        const data = await tilejson();
        expect(data.tiles).toEqual(['https://tiles.example.com/tiles/basemap/48/{z}/{x}/{y}?token=tok']);
        expect(state.protocols.has('cloudtak-basemap')).toBe(false);
    });

    it('points tiles at the pack lookup and keeps the full zoom range while online', async () => {
        const tilejson = await load([pack()]);
        const data = await tilejson();
        expect(data.tiles).toEqual(['cloudtak-basemap://48/{z}/{x}/{y}']);
        expect(data.maxzoom).toBe(15);
        expect(state.protocols.has('cloudtak-basemap')).toBe(true);
    });

    it('lowers the zoom range to what the packs hold while offline', async () => {
        onLine(false);
        const tilejson = await load([pack()]);
        expect((await tilejson()).maxzoom).toBe(12);
    });

    it('describes the basemap from its packs when the TileJSON cannot be fetched', async () => {
        state.online = false;
        onLine(false);
        const tilejson = await load([pack()]);
        const data = await tilejson();
        expect(data.tiles).toEqual(['cloudtak-basemap://48/{z}/{x}/{y}']);
        expect(data.maxzoom).toBe(12);
        expect(state.protocols.has('cloudtak-basemap')).toBe(true);
    });

    it('still fails offline when the basemap has no pack', async () => {
        state.online = false;
        onLine(false);
        const tilejson = await load([]);
        await expect(tilejson()).rejects.toThrow('Failed to fetch');
    });
});
