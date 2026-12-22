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
vi.mock('@capawesome/capacitor-network', () => ({
    Network: { getStatus: vi.fn(async () => ({ connectionType: 'WIFI' })), addListener: vi.fn(async () => ({ remove: () => undefined })) },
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

describe('refreshPackSources', () => {
    async function setup(packs: Array<DBOfflinePack>) {
        await load(packs).then(async (tilejson) => { await tilejson(); });
        return await import('./tilejson.ts');
    }

    it('asks the sources of the changed basemaps for their TileJSON again', async () => {
        const mod = await setup([pack()]);
        const setUrl = vi.fn();
        const other = vi.fn();
        const map = { getSource: (id: string) => id === '1' ? { setUrl } : id === '2' ? { setUrl: other } : undefined };
        mod.refreshPackSources(map, [
            { id: 1, url: '/api/basemap/48/tiles' },
            { id: 2, url: 'https://api.example.com/api/basemap/7/tiles' },
            { id: 3, url: '/api/basemap/48/tiles' },
            { id: 4, url: '/api/files/abc' },
            { id: 5 },
        ], new Set([48]));
        expect(setUrl).toHaveBeenCalledWith('cloudtak-tilejson://1');
        expect(other).not.toHaveBeenCalled();
    });

    it('also asks the bare terrain sources behind hillshade and 3D terrain, which are not profile overlays', async () => {
        const mod = await setup([pack()]);
        const util = await import('../../utils/basemap-config.ts');
        const dem = vi.fn();
        const otherDem = vi.fn();
        const sources: Record<string, { url?: string; setUrl: ReturnType<typeof vi.fn> }> = {
            '__terrain__:48': { url: `cloudtak-tilejson://${util.terrainTileJSONId(48)}`, setUrl: dem },
            '__terrain__': { url: `cloudtak-tilejson://${util.terrainTileJSONId(7)}`, setUrl: otherDem },
            '12': { url: 'cloudtak-tilejson://12', setUrl: vi.fn() },
        };
        const map = { getSource: (id: string) => sources[id], getStyle: () => ({ sources }) };
        mod.refreshPackSources(map, [], new Set([48]));
        expect(dem).toHaveBeenCalledWith(`cloudtak-tilejson://${util.terrainTileJSONId(48)}`);
        expect(otherDem).not.toHaveBeenCalled();
        expect(sources['12'].setUrl).not.toHaveBeenCalled();
        // and for every basemap that has packs when nothing is named
        mod.refreshPackSources(map, []);
        expect(dem).toHaveBeenCalledTimes(2);
        expect(otherDem).not.toHaveBeenCalled();
    });

    it('without a list of basemaps, reloads those that have packs on the device', async () => {
        const mod = await setup([pack()]);
        const setUrl = vi.fn();
        const other = vi.fn();
        const map = { getSource: (id: string) => ({ setUrl: id === '1' ? setUrl : other }) };
        mod.refreshPackSources(map, [{ id: 1, url: '/api/basemap/48/tiles' }, { id: 2, url: '/api/basemap/7/tiles' }]);
        expect(setUrl).toHaveBeenCalledTimes(1);
        expect(other).not.toHaveBeenCalled();
    });
});

describe('basemap TileJSON with Offline maps only', () => {
    async function withSetting(packs: Array<DBOfflinePack>, mode: 'off' | 'mobile' | 'always') {
        vi.resetModules();
        const { db } = await import('../../database.ts');
        await db.offline_pack.bulkPut(packs);
        const only = await import('./offline-only.ts');
        only.setOfflineOnlyMode(mode);
        const mod = await import('./tilejson.ts');
        const util = await import('../../utils/tilejson.ts');
        mod.registerTileJSONProtocol();
        mod.setOverlayTileJSON(1, { url: '/api/basemap/48/tiles', tilejson: null });
        const ask = async () => (await state.protocols.get('cloudtak-tilejson')!({ url: 'cloudtak-tilejson://1' })).data;
        return { ask, only, mod, util };
    }

    it('does not ask the network for the basemap TileJSON, and tiles come only from the packs', async () => {
        const { ask, util } = await withSetting([pack()], 'always');
        const data = await ask();
        expect(util.fetchBasemapTileJSON).not.toHaveBeenCalled();
        expect(data.tiles).toEqual(['cloudtak-basemap://48/{z}/{x}/{y}']);
        expect(data.maxzoom).toBe(12);
        expect(state.protocols.has('cloudtak-basemap')).toBe(true);
    });

    it('uses the TileJSON it already has, without asking, and lowers the zoom range to the packs', async () => {
        const { ask, mod, util } = await withSetting([pack()], 'always');
        mod.setOverlayTileJSON(1, { url: '/api/basemap/48/tiles', tilejson: state.fetched as never });
        const data = await ask();
        expect(util.fetchBasemapTileJSON).not.toHaveBeenCalled();
        expect(data.tiles).toEqual(['cloudtak-basemap://48/{z}/{x}/{y}']);
        expect(data.maxzoom).toBe(12);
    });

    it('does not apply to a basemap without packs', async () => {
        const { ask, util } = await withSetting([], 'always');
        const data = await ask();
        expect(util.fetchBasemapTileJSON).toHaveBeenCalled();
        expect(data.tiles).toEqual(['https://tiles.example.com/tiles/basemap/48/{z}/{x}/{y}?token=tok']);
    });

    it('does not apply when it is off, and on mobile data not while the link is not metered', async () => {
        for (const mode of ['off', 'mobile'] as const) {
            const { ask, util } = await withSetting([pack()], mode);
            const data = await ask();
            expect(util.fetchBasemapTileJSON).toHaveBeenCalled();
            expect(data.maxzoom).toBe(15);
        }
    });

    it('applies on mobile data while the link is metered', async () => {
        const { ask, only, util } = await withSetting([pack()], 'mobile');
        const stop = only.watchOfflineOnly(vi.fn());
        const { Network } = await import('@capawesome/capacitor-network');
        vi.mocked(Network.getStatus).mockResolvedValue({ connectionType: 'CELLULAR' } as never);
        stop();
        const second = only.watchOfflineOnly(vi.fn());
        await vi.waitFor(() => expect(only.offlineOnlyActive.value).toBe(true));
        const data = await ask();
        expect(util.fetchBasemapTileJSON).not.toHaveBeenCalled();
        expect(data.tiles).toEqual(['cloudtak-basemap://48/{z}/{x}/{y}']);
        second();
        vi.mocked(Network.getStatus).mockResolvedValue({ connectionType: 'WIFI' } as never);
    });
});
