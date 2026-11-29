import { describe, expect, it, vi, beforeEach } from 'vitest';

const { std, ensureSprite } = vi.hoisted(() => ({
    std: vi.fn(),
    ensureSprite: vi.fn(async () => {}),
}));

vi.mock('../database.ts', () => ({ db: { overlay: { put: vi.fn(async () => {}) }, profile: { get: vi.fn(async () => undefined) } } }));
vi.mock('../std.js', () => ({ std, server: {}, stdurl: (path: string) => new URL(path, 'https://cloudtak.test') }));
vi.mock('@capacitor/preferences', () => ({ Preferences: { get: vi.fn(async () => ({ value: 'tok' })) } }));
vi.mock('../utils/overlay-sprite.ts', () => ({ ensureSprite }));
vi.mock('../base/profile.ts', () => ({ default: { get: vi.fn(async () => undefined) } }));

// The parts of a MapLibre map that terrain and source handling use
class FakeMap {
    sources = new Map<string, Record<string, unknown>>();
    terrain: { source: string } | null = null;
    getStyle() {
        return { sources: Object.fromEntries(this.sources) };
    }
    getSource(id: string) {
        return this.sources.get(id);
    }
    addSource(id: string, spec: Record<string, unknown>) {
        this.sources.set(id, spec);
    }
    getTerrain() {
        return this.terrain;
    }
    setTerrain(terrain: { source: string } | null) {
        this.terrain = terrain;
    }
    setGlobalStateProperty() {}
    getPitch() {
        return 0;
    }
    easeTo() {}
    getLayer() {
        return undefined;
    }
}

const map = new FakeMap();
const mapStore = {
    map,
    terrainEnabled: false,
    terrainByBasemap: {} as Record<string, number>,
    terrainOverrideSource: null as string | null,
    updateBackground: vi.fn(),
    updateAttribution: vi.fn(async () => {}),
    syncTerrain: vi.fn(async () => {}),
};
vi.mock('../stores/map.ts', () => ({ useMapStore: () => mapStore }));
vi.mock('../stores/map.js', () => ({ useMapStore: () => mapStore }));
vi.mock('../stores/modules/feature-visibility.ts', () => ({ FeatureVisibility: { applyToOverlay: vi.fn(async () => {}) } }));
const { setOverlayTileJSON } = vi.hoisted(() => ({ setOverlayTileJSON: vi.fn() }));
vi.mock('../stores/modules/tilejson.ts', () => ({
    registerTileJSONProtocol: vi.fn(),
    setOverlayTileJSON,
    clearOverlayTileJSON: vi.fn(),
    tileJSONSourceUrl: (id: number) => `cloudtak-tilejson://${id}`,
}));

import Overlay from './overlay-class.ts';

async function makeOverlay(id: number, opts: { type?: string; visible?: boolean; tilejson?: unknown; skipLayers?: boolean } = {}) {
    return Overlay.create({
        id, name: `overlay-${id}`, active: false, username: 'test',
        frequency: null, iconset: null,
        created: new Date().toISOString(), updated: new Date().toISOString(),
        actions: { feature: [] }, pos: 0, type: opts.type ?? 'vector', opacity: 1, visible: opts.visible ?? true,
        mode: 'basemap', mode_id: '3', encoding: null, attribution: '',
        url: 'https://example.test/tiles',
        styles: [],
        token: null, tilejson: opts.tilejson ?? null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any, { skipLayers: opts.skipLayers ?? true });
}

beforeEach(() => {
    map.sources.clear();
    map.terrain = null;
    mapStore.terrainEnabled = false;
    mapStore.terrainOverrideSource = null;
    std.mockReset();
    ensureSprite.mockClear();
});

describe('applyTerrain', () => {
    it('drapes terrain from the overlay\'s own source by default', async () => {
        const dem = await makeOverlay(5, { type: 'raster-dem' });
        map.addSource('5', { type: 'raster-dem' });
        dem.applyTerrain();
        expect(map.terrain?.source).toBe('5');
        expect(mapStore.terrainEnabled).toBe(true);
    });

    it('uses the terrain assigned to the visible basemap instead', async () => {
        const dem = await makeOverlay(5, { type: 'raster-dem' });
        map.addSource('5', { type: 'raster-dem' });
        map.addSource('__terrain__:9', { type: 'raster-dem' });
        mapStore.terrainOverrideSource = '__terrain__:9';
        dem.applyTerrain();
        expect(map.terrain?.source).toBe('__terrain__:9');
    });

    it('switches back to the overlay\'s own source when the assignment goes away', async () => {
        const dem = await makeOverlay(5, { type: 'raster-dem' });
        map.addSource('5', { type: 'raster-dem' });
        map.addSource('__terrain__:9', { type: 'raster-dem' });
        mapStore.terrainOverrideSource = '__terrain__:9';
        dem.applyTerrain();
        mapStore.terrainOverrideSource = null;
        dem.applyTerrain();
        expect(map.terrain?.source).toBe('5');
    });

    it('ignores an assigned source that is not on the map', async () => {
        const dem = await makeOverlay(5, { type: 'raster-dem' });
        map.addSource('5', { type: 'raster-dem' });
        mapStore.terrainOverrideSource = '__terrain__:9';
        dem.applyTerrain();
        expect(map.terrain?.source).toBe('5');
    });

    it('turns terrain off when the overlay is hidden, whichever source was draped', async () => {
        const dem = await makeOverlay(5, { type: 'raster-dem' });
        map.addSource('5', { type: 'raster-dem' });
        map.addSource('__terrain__:9', { type: 'raster-dem' });
        mapStore.terrainOverrideSource = '__terrain__:9';
        dem.applyTerrain();
        dem.visible = false;
        dem.applyTerrain();
        expect(map.terrain).toBeNull();
        expect(mapStore.terrainEnabled).toBe(false);
    });
});

describe('Overlay.ensureTerrainSource', () => {
    it('registers the assigned raster-dem basemap as its own source', async () => {
        std.mockResolvedValue({ id: 9, type: 'raster-dem', tilesize: 256, encoding: 'terrarium' });
        const source = await Overlay.ensureTerrainSource(mapStore as never, 9);
        expect(source).toBe('__terrain__:9');
        expect(map.getSource('__terrain__:9')).toEqual({
            type: 'raster-dem',
            url: 'cloudtak-tilejson://-1000009',
            tileSize: 256,
            encoding: 'terrarium',
        });
        // The protocol fetches the TileJSON from the tile server and stamps the token on it
        expect(setOverlayTileJSON).toHaveBeenCalledWith(-1000009, { url: '/api/basemap/9/tiles', tilejson: null });
    });

    it('reuses a source it already registered', async () => {
        map.addSource('__terrain__:9', { type: 'raster-dem' });
        expect(await Overlay.ensureTerrainSource(mapStore as never, 9)).toBe('__terrain__:9');
        expect(std).not.toHaveBeenCalled();
    });

    it('returns null, with no fallback, when the basemap is not raster-dem', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        std.mockResolvedValue({ id: 9, type: 'raster' });
        expect(await Overlay.ensureTerrainSource(mapStore as never, 9)).toBeNull();
        expect(map.getSource('__terrain__:9')).toBeUndefined();
        warn.mockRestore();
    });

    it('returns null when the basemap cannot be loaded', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        std.mockRejectedValue(new Error('404'));
        expect(await Overlay.ensureTerrainSource(mapStore as never, 9)).toBeNull();
        warn.mockRestore();
    });

    it('still returns the shared terrain source when no basemap is assigned', async () => {
        map.addSource('5', { type: 'raster-dem' });
        expect(await Overlay.ensureTerrainSource(mapStore as never)).toBe('5');
    });
});

describe('Overlay.init sprite', () => {
    it('registers the sprite named by the overlay\'s TileJSON', async () => {
        await makeOverlay(7, {
            tilejson: { tiles: ['https://x/{z}/{x}/{y}'], sprite: 'https://maps.example.com/sprites', spriteId: 'aws-hybrid-light' },
        });
        expect(ensureSprite).toHaveBeenCalledWith(map, { id: 'aws-hybrid-light', url: 'https://maps.example.com/sprites' });
    });

    it('does nothing for an overlay without a sprite', async () => {
        await makeOverlay(8, { tilejson: { tiles: ['https://x/{z}/{x}/{y}'] } });
        expect(ensureSprite).not.toHaveBeenCalled();
    });
});
