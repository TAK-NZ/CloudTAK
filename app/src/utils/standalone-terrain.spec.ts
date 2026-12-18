import { describe, it, expect, vi } from 'vitest';
import { applyStandaloneTerrain } from './standalone-terrain.ts';
import type { TerrainMap } from './standalone-terrain.ts';

function fakeMap(opts: { sources?: string[]; terrain?: string | null; pitch?: number } = {}) {
    const state = { terrain: opts.terrain ?? null };
    const map = {
        getSource: vi.fn((id: string) => (opts.sources ?? []).includes(id) ? {} : undefined),
        getTerrain: vi.fn(() => state.terrain ? { source: state.terrain } : null),
        setTerrain: vi.fn((spec: { source: string } | null) => { state.terrain = spec ? spec.source : null; }),
        setGlobalStateProperty: vi.fn(),
        getPitch: vi.fn(() => opts.pitch ?? 0),
        easeTo: vi.fn(),
    };
    return map satisfies TerrainMap;
}

describe('applyStandaloneTerrain', () => {
    it('turns 3D on with the assigned source and tilts a flat map', () => {
        const map = fakeMap({ sources: ['__terrain__:5'] });
        expect(applyStandaloneTerrain(map, '__terrain__:5', true, { ease: true })).toBe(true);
        expect(map.setTerrain).toHaveBeenCalledWith({ source: '__terrain__:5', exaggeration: 1.5 });
        expect(map.setGlobalStateProperty).toHaveBeenCalledWith('3d', true);
        expect(map.setGlobalStateProperty).toHaveBeenCalledWith('terrainExaggeration', 1.5);
        expect(map.easeTo).toHaveBeenCalledWith({ pitch: 45 });
    });

    it('does not tilt unless asked, or when the map is already tilted', () => {
        const flat = fakeMap({ sources: ['__terrain__:5'] });
        applyStandaloneTerrain(flat, '__terrain__:5', true);
        expect(flat.easeTo).not.toHaveBeenCalled();
        const tilted = fakeMap({ sources: ['__terrain__:5'], pitch: 30 });
        applyStandaloneTerrain(tilted, '__terrain__:5', true, { ease: true });
        expect(tilted.easeTo).not.toHaveBeenCalled();
    });

    it('does not set terrain again when it already uses the source', () => {
        const map = fakeMap({ sources: ['__terrain__:5'], terrain: '__terrain__:5' });
        expect(applyStandaloneTerrain(map, '__terrain__:5', true)).toBe(true);
        expect(map.setTerrain).not.toHaveBeenCalled();
    });

    it('switches to a new assigned source while 3D stays on', () => {
        const map = fakeMap({ sources: ['__terrain__:5', '__terrain__:6'], terrain: '__terrain__:5' });
        expect(applyStandaloneTerrain(map, '__terrain__:6', true)).toBe(true);
        expect(map.setTerrain).toHaveBeenCalledWith({ source: '__terrain__:6', exaggeration: 1.5 });
    });

    it('turns 3D off and levels the map', () => {
        const map = fakeMap({ sources: ['__terrain__:5'], terrain: '__terrain__:5' });
        expect(applyStandaloneTerrain(map, '__terrain__:5', false, { ease: true })).toBe(false);
        expect(map.setTerrain).toHaveBeenCalledWith(null);
        expect(map.setGlobalStateProperty).toHaveBeenCalledWith('3d', false);
        expect(map.easeTo).toHaveBeenCalledWith({ pitch: 0 });
    });

    it('drops 3D when the basemap no longer has an assigned source', () => {
        const map = fakeMap({ terrain: '__terrain__:5' });
        expect(applyStandaloneTerrain(map, null, true)).toBe(false);
        expect(map.setTerrain).toHaveBeenCalledWith(null);
    });

    it('leaves terrain owned by a raster-dem overlay alone', () => {
        const map = fakeMap({ terrain: '12' });
        expect(applyStandaloneTerrain(map, null, false)).toBe(false);
        expect(map.setTerrain).not.toHaveBeenCalled();
    });

    it('stays off when the source is not on the map', () => {
        const map = fakeMap();
        expect(applyStandaloneTerrain(map, '__terrain__:5', true)).toBe(false);
        expect(map.setTerrain).not.toHaveBeenCalled();
    });
});
