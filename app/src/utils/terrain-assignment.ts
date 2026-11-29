import Config from '../base/config.ts';
import { server } from '../std.ts';
import { terrainIdForBasemap, withTerrain } from './basemap-config.ts';

const KEY = 'map::terrain::by-basemap';

/**
 * The terrain (raster-dem) basemap assigned to a basemap, read straight from the server because
 * the cached copy can be a day old
 */
export async function readTerrainAssignment(basemapId: number): Promise<number | null> {
    const cfg = await Config.refresh([KEY]);
    return terrainIdForBasemap(cfg[KEY], basemapId);
}

/**
 * Assign a terrain to a basemap, or clear it with null, in the shared map::terrain::by-basemap
 * setting. The setting is re-read first so a change made elsewhere since the editor opened is kept.
 */
export async function writeTerrainAssignment(basemapId: number, terrainId: number | null): Promise<void> {
    const cfg = await Config.refresh([KEY]);
    const next = withTerrain(cfg[KEY], basemapId, terrainId);
    const res = await server.PUT('/api/config', {
        body: { [KEY]: Object.keys(next).length ? next : null },
    });
    if (res.error) throw new Error(`The basemap was saved but its terrain was not: ${res.error.message}`);
    // The config endpoint reports success even when it could not store a key, so read it back
    const saved = await Config.refresh([KEY]);
    if (terrainIdForBasemap(saved[KEY], basemapId) !== terrainId) {
        throw new Error('The basemap was saved but the server did not keep its terrain');
    }
}
