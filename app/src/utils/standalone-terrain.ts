import { TERRAIN_EXAGGERATION } from './styles.ts';
/**
 * 3D terrain for a terrain basemap assigned to the visible basemap when the profile has no raster-dem
 * overlay of its own. With such an overlay the overlay owns the toggle (Overlay.applyTerrain); without
 * one, these helpers draw the assigned source directly.
 */

/** The parts of a MapLibre map these helpers use */
export interface TerrainMap {
    getSource(id: string): unknown;
    getTerrain(): { source: string } | null | undefined;
    setTerrain(spec: { source: string; exaggeration: number } | null): unknown;
    setGlobalStateProperty(name: string, value: unknown): unknown;
    getPitch(): number;
    easeTo(opts: { pitch: number }): unknown;
}

export const ASSIGNED_TERRAIN_PREFIX = '__terrain__:';
/** Terrain exaggeration used for every terrain source; also published as the `terrainExaggeration` global state */
export { TERRAIN_EXAGGERATION };

/**
 * Bring the map's terrain in line with the assigned source and whether the user has 3D on.
 * Returns the resulting 3D state.
 */
export function applyStandaloneTerrain(
    map: TerrainMap,
    source: string | null,
    enabled: boolean,
    opts: { ease?: boolean } = {},
): boolean {
    const current = map.getTerrain()?.source;
    if (enabled && source && map.getSource(source)) {
        if (current !== source) map.setTerrain({ source, exaggeration: TERRAIN_EXAGGERATION });
        map.setGlobalStateProperty('terrainExaggeration', TERRAIN_EXAGGERATION);
        map.setGlobalStateProperty('3d', true);
        if (opts.ease && map.getPitch() === 0) map.easeTo({ pitch: 45 });
        return true;
    }
    // Only take down terrain this module put up, never an overlay's own
    if (current && current.startsWith(ASSIGNED_TERRAIN_PREFIX)) {
        map.setTerrain(null);
        map.setGlobalStateProperty('3d', false);
        if (opts.ease) map.easeTo({ pitch: 0 });
    }
    return false;
}
