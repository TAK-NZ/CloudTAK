import { inflateSync } from 'node:zlib';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makePMTilesWithTiles, toBase64 } from '../../test/pmtiles-fixture.ts';
import type { DBOfflinePack } from '../../database.ts';

const state = vi.hoisted(() => ({
    files: new Map<string, Uint8Array>(),
    protocols: new Map<string, (params: { url: string }, abort: AbortController) => Promise<{ data: ArrayBuffer }>>(),
}));

vi.mock('maplibre-gl', () => ({
    addProtocol: (name: string, fn: never) => { state.protocols.set(name, fn); },
}));
vi.mock('@capawesome/capacitor-network', () => ({
    Network: { getStatus: vi.fn(async () => ({ connectionType: 'WIFI' })), addListener: vi.fn(async () => ({ remove: () => undefined })) },
}));
vi.mock('@capacitor/core', () => ({
    Capacitor: { getPlatform: () => 'android', convertFileSrc: (uri: string) => uri }
}));
vi.mock('@capacitor/filesystem', () => ({
    Directory: { Documents: 'DOCUMENTS', External: 'EXTERNAL' },
    Filesystem: {
        readFile: vi.fn(async ({ path, offset, length }: { path: string; offset: number; length: number }) => {
            const file = state.files.get(path);
            if (!file) throw new Error('File does not exist');
            return { data: toBase64(file.slice(offset, offset + length)) };
        }),
    }
}));

/** The pixels of an 8-bit RGB PNG that is not interlaced */
function decodeRgbPng(bytes: Uint8Array): Array<[number, number, number]> {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    expect([bytes[24], bytes[25], bytes[28]]).toEqual([8, 2, 0]);
    const parts: Array<Buffer> = [];
    for (let at = 8; at < bytes.length;) {
        const length = view.getUint32(at);
        if (String.fromCharCode(...bytes.slice(at + 4, at + 8)) === 'IDAT') parts.push(Buffer.from(bytes.slice(at + 8, at + 8 + length)));
        at += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(parts));
    const stride = width * 3;
    const out = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        for (let i = 0; i < stride; i++) {
            const value = raw[y * (stride + 1) + 1 + i];
            const left = i >= 3 ? out[y * stride + i - 3] : 0;
            const up = y > 0 ? out[(y - 1) * stride + i] : 0;
            const upLeft = y > 0 && i >= 3 ? out[(y - 1) * stride + i - 3] : 0;
            const paeth = (() => {
                const p = left + up - upLeft;
                const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
                return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
            })();
            out[y * stride + i] = (value + [0, left, up, (left + up) >> 1, paeth][filter]) & 255;
        }
    }
    return Array.from({ length: width * height }, (_, n) => [out[n * 3], out[n * 3 + 1], out[n * 3 + 2]] as [number, number, number]);
}
const BOUNDS: [number, number, number, number] = [172.5, -41.8, 178.9, -34.2];
// Zoom 6 tile over Auckland, and one over Southland, which is outside BOUNDS
function tileOf(lon: number, lat: number, z: number): [number, number] {
    const n = 2 ** z;
    const x = Math.floor((lon + 180) / 360 * n);
    const rad = lat * Math.PI / 180;
    const y = Math.floor((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n);
    return [x, y];
}
const [AX, AY] = tileOf(174.8, -36.9, 6);
const [SX, SY] = tileOf(168.0, -46.0, 6);

function row(id: string, over: Partial<DBOfflinePack> = {}): DBOfflinePack {
    return {
        id,
        basemap: 48,
        basemap_name: 'LINZ Topographic',
        tileset: id,
        label: id,
        group: 'Islands',
        size: 100,
        sha256: null,
        source_date: '2026-11-01',
        tile_type: 'mvt',
        bounds: BOUNDS,
        minzoom: 0,
        maxzoom: 12,
        layers: ['water'],
        state: 'complete',
        started: 1,
        installed: 1,
        ...over,
    };
}

function archive(tiles: Array<[number, number, number, number]>) {
    return makePMTilesWithTiles(tiles.map(([z, x, y, value]) => ({ z, x, y, data: Uint8Array.from([value]) })));
}

async function load() {
    vi.resetModules();
    const mod = await import('./basemap-packs.ts');
    const { db } = await import('../../database.ts');
    return { mod, db };
}

function onLine(value: boolean) {
    Object.defineProperty(globalThis.navigator, 'onLine', { value, configurable: true });
}

async function request(url: string) {
    const handler = state.protocols.get('cloudtak-basemap')!;
    const res = await handler({ url }, new AbortController());
    return new Uint8Array(res.data);
}

beforeEach(async () => {
    await Dexie.delete('CloudTAK');
    state.files.clear();
    state.protocols.clear();
    onLine(true);
    vi.unstubAllGlobals();
});

describe('registry', () => {
    it('lists the finished packs of a basemap, the newest source data first', async () => {
        const { mod, db } = await load();
        await db.offline_pack.bulkPut([
            row('pack-48-old', { source_date: '2026-05-01' }),
            row('pack-48-new', { source_date: '2026-11-01' }),
            row('pack-48-pending', { state: 'pending', source_date: '2027-01-01' }),
            row('pack-7-other', { basemap: 7 }),
        ]);
        await mod.loadPackRegistry();
        expect(mod.packsOf(48).map((pack) => pack.id)).toEqual(['pack-48-new', 'pack-48-old']);
        expect(mod.packsOf(7)).toHaveLength(1);
        expect(mod.packsOf(99)).toEqual([]);
    });

    it('serves every basemap a pack lists, from the one file', async () => {
        const { mod, db } = await load();
        await db.offline_pack.put(row('pack-shared', { basemap: 48, basemaps: [48, 7] }));
        await mod.loadPackRegistry();
        expect(mod.packsOf(48).map((pack) => pack.id)).toEqual(['pack-shared']);
        expect(mod.packsOf(7).map((pack) => pack.id)).toEqual(['pack-shared']);
        expect([...mod.basemapsWithPacks.value].sort()).toEqual([48, 7].sort());
    });
    it('serves only the basemap a pack from before sharing was downloaded for', async () => {
        const { mod, db } = await load();
        await db.offline_pack.put(row('pack-48-old'));
        await mod.loadPackRegistry();
        expect(mod.packsOf(48)).toHaveLength(1);
        expect(mod.packsOf(7)).toEqual([]);
    });
    it('reads the packs again after one is removed', async () => {
        const { mod, db } = await load();
        await db.offline_pack.put(row('pack-48-a'));
        await mod.loadPackRegistry();
        await db.offline_pack.delete('pack-48-a');
        expect(mod.packsOf(48)).toHaveLength(1);
        await mod.reloadPackRegistry();
        expect(mod.packsOf(48)).toEqual([]);
    });
});

describe('onPacksChange', () => {
    it('tells which basemaps changed after the first read, not for the first read itself', async () => {
        const { mod, db } = await load();
        const seen = vi.fn();
        mod.onPacksChange(seen);
        await db.offline_pack.put(row('pack-48-a'));
        await mod.loadPackRegistry();
        expect(seen).not.toHaveBeenCalled();
        await db.offline_pack.put(row('pack-7-b', { basemap: 7 }));
        await mod.reloadPackRegistry();
        expect(seen).toHaveBeenLastCalledWith(new Set([7]));
        await mod.reloadPackRegistry();
        expect(seen).toHaveBeenCalledTimes(1);
        await db.offline_pack.delete('pack-48-a');
        await mod.reloadPackRegistry();
        expect(seen).toHaveBeenLastCalledWith(new Set([48]));
    });

    it('stops when asked', async () => {
        const { mod, db } = await load();
        await mod.loadPackRegistry();
        const seen = vi.fn();
        const stop = mod.onPacksChange(seen);
        stop();
        await db.offline_pack.put(row('pack-48-a'));
        await mod.reloadPackRegistry();
        expect(seen).not.toHaveBeenCalled();
    });
});

describe('basemapsWithPacks', () => {
    it('lists the basemaps that have a finished pack, and follows changes', async () => {
        const { mod, db } = await load();
        await db.offline_pack.bulkPut([row('pack-48-a'), row('pack-7-b', { basemap: 7 }), row('pack-9-c', { basemap: 9, state: 'pending' })]);
        await mod.loadPackRegistry();
        expect([...mod.basemapsWithPacks.value].sort()).toEqual([48, 7].sort());
        await db.offline_pack.delete('pack-7-b');
        await mod.reloadPackRegistry();
        expect([...mod.basemapsWithPacks.value]).toEqual([48]);
    });
});

describe('packTileJSON', () => {
    it('describes the packs as one tile source, covering all their areas', async () => {
        const { mod, db } = await load();
        await db.offline_pack.bulkPut([
            row('pack-48-a', { bounds: [172, -41, 176, -36], maxzoom: 10 }),
            row('pack-48-b', { bounds: [174, -45, 178, -38], maxzoom: 14 }),
        ]);
        await mod.loadPackRegistry();
        const tilejson = mod.packTileJSON(48)!;
        expect(tilejson.tiles).toEqual(['cloudtak-basemap://48/{z}/{x}/{y}']);
        expect(tilejson.bounds).toEqual([172, -45, 178, -36]);
        expect(tilejson.format).toBe('mvt');
        expect(tilejson.vector_layers).toEqual([{ id: 'water' }]);
        expect(mod.packMaxZoom(48)).toBe(14);
        expect(mod.packTileJSON(99)).toBeUndefined();
    });
});

describe('lookupTile', () => {
    it('prefers the pack with the newest source data when two hold the tile', async () => {
        const { mod, db } = await load();
        state.files.set('OfflinePacks/pack-48-old.pmtiles', archive([[6, AX, AY, 1]]));
        state.files.set('OfflinePacks/pack-48-new.pmtiles', archive([[6, AX, AY, 2]]));
        await db.offline_pack.bulkPut([
            row('pack-48-old', { source_date: '2026-05-01' }),
            row('pack-48-new', { source_date: '2026-11-01' }),
        ]);
        await mod.loadPackRegistry();
        const hit = await mod.lookupTile(48, 6, AX, AY);
        expect(hit.pack).toBe('pack-48-new');
        expect(new Uint8Array(hit.data!)).toEqual(Uint8Array.from([2]));
    });

    it('falls through to an older pack that holds the tile', async () => {
        const { mod, db } = await load();
        state.files.set('OfflinePacks/pack-48-old.pmtiles', archive([[6, AX, AY, 1]]));
        state.files.set('OfflinePacks/pack-48-new.pmtiles', archive([]));
        await db.offline_pack.bulkPut([
            row('pack-48-old', { source_date: '2026-05-01' }),
            row('pack-48-new', { source_date: '2026-11-01' }),
        ]);
        await mod.loadPackRegistry();
        expect((await mod.lookupTile(48, 6, AX, AY)).pack).toBe('pack-48-old');
    });

    it('does not open a pack whose area or zoom range does not cover the tile', async () => {
        const { mod, db } = await load();
        await db.offline_pack.put(row('pack-48-a', { minzoom: 3, maxzoom: 8 }));
        await mod.loadPackRegistry();
        // no file: reading would throw
        expect(await mod.lookupTile(48, 6, SX, SY)).toEqual({ inside: false });
        expect(await mod.lookupTile(48, 9, AX * 8, AY * 8)).toEqual({ inside: false });
        expect(await mod.lookupTile(48, 2, 0, 0)).toEqual({ inside: false });
    });

    it('says when a tile is inside a pack area but the pack has nothing there', async () => {
        const { mod, db } = await load();
        state.files.set('OfflinePacks/pack-48-a.pmtiles', archive([]));
        await db.offline_pack.put(row('pack-48-a'));
        await mod.loadPackRegistry();
        expect(await mod.lookupTile(48, 6, AX, AY)).toEqual({ inside: true });
    });
});

describe('cloudtak-basemap protocol', () => {
    async function setup(over: Partial<DBOfflinePack> = {}) {
        const loaded = await load();
        state.files.set('OfflinePacks/pack-48-a.pmtiles', archive([[6, AX, AY, 5]]));
        await loaded.db.offline_pack.put(row('pack-48-a', over));
        await loaded.mod.loadPackRegistry();
        loaded.mod.registerBasemapPackProtocol();
        return loaded;
    }

    it('serves a tile from the pack without touching the network', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        await setup();
        expect(await request(`cloudtak-basemap://48/6/${AX}/${AY}`)).toEqual(Uint8Array.from([5]));
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('asks the network for a tile no pack holds while online', async () => {
        const fetchMock = vi.fn(async () => new Response(Uint8Array.from([7, 7]), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const { mod } = await setup();
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}?token=abc');
        expect(await request(`cloudtak-basemap://48/6/${SX}/${SY}`)).toEqual(Uint8Array.from([7, 7]));
        expect(fetchMock).toHaveBeenCalledWith(`https://tiles.example.com/48/6/${SX}/${SY}?token=abc`, expect.anything());
    });

    it('gives an empty tile at once, without a request, inside a pack area while offline', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const { mod } = await setup();
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}');
        onLine(false);
        expect(await request(`cloudtak-basemap://48/6/${AX - 1}/${AY}`)).toHaveLength(0);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('gives an empty tile when the network fails while offline outside every pack', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
        const { mod } = await setup();
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}');
        onLine(false);
        expect(await request(`cloudtak-basemap://48/6/${SX}/${SY}`)).toHaveLength(0);
    });

    it('gives a transparent image instead of an empty body for a raster pack', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
        const { mod } = await setup({ tile_type: 'png' });
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}');
        const bytes = await request(`cloudtak-basemap://48/6/${SX}/${SY}`);
        expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    });

    it('gives a flat sea-level tile, not a transparent one, for an elevation pack', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
        const { mod } = await setup({ tile_type: 'png', basemap_type: 'raster-dem' });
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}');
        const bytes = await request(`cloudtak-basemap://48/6/${SX}/${SY}`);
        expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
        // 256 x 256 pixels of Terrain-RGB (1, 134, 160), which the mapbox encoding reads as a height of 0 m
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        expect([view.getUint32(16), view.getUint32(20)]).toEqual([256, 256]);
        const pixels = decodeRgbPng(bytes);
        expect(pixels.length).toBe(256 * 256);
        expect(pixels.every(([r, g, b]) => r === 1 && g === 134 && b === 160)).toBe(true);
        // mapbox encoding: height = -10000 + (R * 256 * 256 + G * 256 + B) * 0.1
        expect(-10000 + (1 * 65536 + 134 * 256 + 160) * 0.1).toBeCloseTo(0);
    });
    it('lets a network failure through while online', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
        const { mod } = await setup();
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}');
        await expect(request(`cloudtak-basemap://48/6/${SX}/${SY}`)).rejects.toThrow('Failed to fetch');
    });

    it('rejects a URL it does not understand', async () => {
        await setup();
        await expect(request('cloudtak-basemap://48/6/1')).rejects.toThrow('Unsupported');
    });
});

describe('cloudtak-basemap protocol with Offline maps only', () => {
    async function withSetting(mode: 'off' | 'always') {
        const loaded = await load();
        state.files.set('OfflinePacks/pack-48-a.pmtiles', archive([[6, AX, AY, 5]]));
        await loaded.db.offline_pack.put(row('pack-48-a'));
        await loaded.mod.loadPackRegistry();
        loaded.mod.registerBasemapPackProtocol();
        const only = await import('./offline-only.ts');
        only.setOfflineOnlyMode(mode);
        return { ...loaded, only };
    }

    it('serves the tiles the packs hold as before', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        await withSetting('always');
        expect(await request(`cloudtak-basemap://48/6/${AX}/${AY}`)).toEqual(Uint8Array.from([5]));
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('answers a tile no pack holds with an empty one, without a request, even online', async () => {
        const fetchMock = vi.fn(async () => new Response(Uint8Array.from([7, 7]), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const { mod } = await withSetting('always');
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}');
        expect(await request(`cloudtak-basemap://48/6/${SX}/${SY}`)).toHaveLength(0);
        expect(await request(`cloudtak-basemap://48/6/${AX - 1}/${AY}`)).toHaveLength(0);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('gives a transparent image for a raster pack', async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const loaded = await load();
        state.files.set('OfflinePacks/pack-48-a.pmtiles', archive([]));
        await loaded.db.offline_pack.put(row('pack-48-a', { tile_type: 'png' }));
        await loaded.mod.loadPackRegistry();
        loaded.mod.registerBasemapPackProtocol();
        (await import('./offline-only.ts')).setOfflineOnlyMode('always');
        const bytes = await request(`cloudtak-basemap://48/6/${SX}/${SY}`);
        expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('still uses the network for what the packs lack while the setting is off', async () => {
        const fetchMock = vi.fn(async () => new Response(Uint8Array.from([7, 7]), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const { mod } = await withSetting('off');
        mod.setPackNetworkTemplate(48, 'https://tiles.example.com/48/{z}/{x}/{y}');
        expect(await request(`cloudtak-basemap://48/6/${SX}/${SY}`)).toEqual(Uint8Array.from([7, 7]));
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
